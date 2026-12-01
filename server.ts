import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  ALLOWED_REACTIONS,
  checkRaceFinish,
  createInitialRoomState,
  createRacerState,
  findRacerSlot,
  generateRandomRoomCode,
  INTRO_DURATION_MS,
  type InternalRacerMeta,
  normalizeCode,
  resetRacersForStart as resetRoomRacers,
  resolveCarCollision,
  sanitizeName,
  stepRacer,
  TICK_MS,
} from './src/shared/raceEngine.ts';
import { TRACKS } from './src/shared/tracks.ts';
import type {
  ClientMessage,
  PlayerSlot,
  RoomState,
  ServerMessage,
} from './src/types/game.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

interface ServerRoom {
  state: RoomState;
  sockets: Map<string, WebSocket>;
  httpPlayers: Set<string>;
  meta: Record<PlayerSlot, InternalRacerMeta>;
  raceStartAt: number | null;
  introTimer: ReturnType<typeof setInterval> | null;
  countdownTimer: ReturnType<typeof setInterval> | null;
  loopTimer: ReturnType<typeof setInterval> | null;
  lastTickAt: number;
  updatedAt: number;
}

interface HttpSession {
  queue: ServerMessage[];
  lastSeenAt: number;
  roomCode: string | null;
}

const rooms = new Map<string, ServerRoom>();
const httpSessions = new Map<string, HttpSession>();

function generateRoomCode(): string {
  const code = generateRandomRoomCode();
  return rooms.has(code) ? generateRoomCode() : code;
}

function resetRacersForStart(room: ServerRoom): void {
  resetRoomRacers(room.state, room.meta);
}

function stopRoomTimers(room: ServerRoom): void {
  if (room.introTimer) {
    clearInterval(room.introTimer);
    room.introTimer = null;
  }
  if (room.countdownTimer) {
    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
  }
  if (room.loopTimer) {
    clearInterval(room.loopTimer);
    room.loopTimer = null;
  }
}

function sendJson(ws: WebSocket, payload: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function enqueueHttpMessage(playerId: string, payload: ServerMessage): void {
  let session = httpSessions.get(playerId);
  if (!session) {
    session = { queue: [], lastSeenAt: Date.now(), roomCode: null };
    httpSessions.set(playerId, session);
  }
  if (payload.type === 'room:state') {
    const existingIdx = session.queue.findIndex((m) => m.type === 'room:state');
    if (existingIdx >= 0) {
      session.queue[existingIdx] = payload;
      return;
    }
  }
  if (session.queue.length >= 24) {
    session.queue.shift();
  }
  session.queue.push(payload);
}

function deliverToPlayer(ws: WebSocket | null, playerId: string, payload: ServerMessage): void {
  if (ws) {
    sendJson(ws, payload);
  } else if (playerId) {
    enqueueHttpMessage(playerId, payload);
  }
}

function broadcastRoom(room: ServerRoom): void {
  room.updatedAt = Date.now();
  const payload: ServerMessage = { type: 'room:state', room: room.state };
  const serialized = JSON.stringify(payload);
  for (const ws of room.sockets.values()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(serialized);
    }
  }
  for (const pid of room.httpPlayers) {
    if (!room.sockets.has(pid)) {
      enqueueHttpMessage(pid, payload);
    }
  }
}

function beginCountdown(room: ServerRoom): void {
  room.state.status = 'COUNTDOWN';
  room.state.elapsedMs = 0;
  room.state.countdownValue = 3;
  broadcastRoom(room);

  room.countdownTimer = setInterval(() => {
    if (room.state.status !== 'COUNTDOWN') {
      stopRoomTimers(room);
      return;
    }

    if (room.state.countdownValue > 1) {
      room.state.countdownValue -= 1;
      broadcastRoom(room);
      return;
    }

    // Countdown reached GO!
    if (room.countdownTimer) {
      clearInterval(room.countdownTimer);
      room.countdownTimer = null;
    }

    room.state.countdownValue = 0;
    room.state.status = 'RACING';
    room.raceStartAt = Date.now();
    room.lastTickAt = room.raceStartAt;
    broadcastRoom(room);

    room.loopTimer = setInterval(() => {
      if (room.state.status !== 'RACING' || !room.raceStartAt) {
        stopRoomTimers(room);
        return;
      }

      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0.01, (now - room.lastTickAt) / 1000));
      room.lastTickAt = now;
      room.state.elapsedMs = now - room.raceStartAt;

      const p1 = room.state.players.P1;
      const p2 = room.state.players.P2;

      if (p1) {
        stepRacer(p1, p2, room.meta.P1, room.state.trackId, dt, now, room.raceStartAt);
      }
      if (p2) {
        stepRacer(p2, p1, room.meta.P2, room.state.trackId, dt, now, room.raceStartAt);
      }

      resolveCarCollision(room.state);

      if (checkRaceFinish(room.state)) {
        stopRoomTimers(room);
      }

      broadcastRoom(room);
    }, TICK_MS);
  }, 700);
}

function startRaceCountdown(room: ServerRoom): void {
  stopRoomTimers(room);
  resetRacersForStart(room);
  room.state.status = 'INTRO';
  room.state.elapsedMs = 0;
  room.state.countdownValue = 3;
  const introStartedAt = Date.now();
  broadcastRoom(room);

  room.introTimer = setInterval(() => {
    if (room.state.status !== 'INTRO') {
      stopRoomTimers(room);
      return;
    }
    const elapsed = Date.now() - introStartedAt;
    room.state.elapsedMs = Math.min(INTRO_DURATION_MS, elapsed);
    broadcastRoom(room);

    if (elapsed >= INTRO_DURATION_MS) {
      if (room.introTimer) {
        clearInterval(room.introTimer);
        room.introTimer = null;
      }
      beginCountdown(room);
    }
  }, 100);
}

// Clean up abandoned rooms older than 45 minutes and stale HTTP polling sessions
setInterval(() => {
  const cutoff = Date.now() - 45 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const anyConnected =
      Boolean(room.state.players.P1?.connected) || Boolean(room.state.players.P2?.connected);
    if (!anyConnected && room.updatedAt < cutoff) {
      stopRoomTimers(room);
      rooms.delete(code);
    }
  }

  const httpCutoff = Date.now() - 25_000;
  for (const [pid, session] of httpSessions.entries()) {
    if (session.lastSeenAt < httpCutoff) {
      if (session.roomCode) {
        const room = rooms.get(session.roomCode);
        if (room && !room.sockets.has(pid)) {
          room.httpPlayers.delete(pid);
          const player = findRacerSlot(room.state, pid);
          if (player) {
            player.connected = false;
            room.meta[player.slot].input = { steer: 0, brake: false, nitro: false };
            broadcastRoom(room);
          }
        }
      }
      httpSessions.delete(pid);
    }
  }
}, 15 * 1000);

function handleClientMessage(
  msg: ClientMessage,
  ws: WebSocket | null,
  fallbackPlayerId: string,
  onAttach?: (roomCode: string | null, playerId: string | null) => void,
): void {
  const replyPid =
    'playerId' in msg && typeof msg.playerId === 'string' && msg.playerId
      ? msg.playerId
      : fallbackPlayerId;

  if (msg.type === 'ping') {
    deliverToPlayer(ws, replyPid, { type: 'pong' });
    return;
  }

  if (msg.type === 'room:create') {
    const playerId = typeof msg.playerId === 'string' && msg.playerId ? msg.playerId : '';
    if (!playerId) {
      deliverToPlayer(ws, replyPid, { type: 'room:error', message: 'Missing player identifier.' });
      return;
    }
    const playerName = sanitizeName(msg.playerName);
    const code = generateRoomCode();
    const state = createInitialRoomState(code, playerId, playerName);
    const room: ServerRoom = {
      state,
      sockets: ws ? new Map([[playerId, ws]]) : new Map(),
      httpPlayers: ws ? new Set() : new Set([playerId]),
      meta: {
        P1: { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 },
        P2: { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 },
      },
      raceStartAt: null,
      introTimer: null,
      countdownTimer: null,
      loopTimer: null,
      lastTickAt: Date.now(),
      updatedAt: Date.now(),
    };
    rooms.set(code, room);
    if (!ws) {
      const session = httpSessions.get(playerId) ?? {
        queue: [],
        lastSeenAt: Date.now(),
        roomCode: code,
      };
      session.roomCode = code;
      session.lastSeenAt = Date.now();
      httpSessions.set(playerId, session);
    }
    onAttach?.(code, playerId);
    deliverToPlayer(ws, playerId, { type: 'room:joined', room: room.state, yourSlot: 'P1' });
    return;
  }

  if (msg.type === 'room:join' || msg.type === 'room:rejoin') {
    const code = normalizeCode(msg.code);
    const playerId = typeof msg.playerId === 'string' && msg.playerId ? msg.playerId : '';
    const playerName = sanitizeName(msg.playerName);

    if (!code || !playerId) {
      deliverToPlayer(ws, replyPid, {
        type: 'room:error',
        message: 'Enter a valid 6-character room code.',
      });
      return;
    }

    const room = rooms.get(code);
    if (!room) {
      deliverToPlayer(ws, playerId, {
        type: 'room:error',
        message: `Room ${code} was not found. Ask your opponent to check the code or create a new room.`,
      });
      return;
    }

    const attachPlayer = () => {
      if (ws) {
        room.sockets.set(playerId, ws);
        room.httpPlayers.delete(playerId);
      } else {
        room.httpPlayers.add(playerId);
        const session = httpSessions.get(playerId) ?? {
          queue: [],
          lastSeenAt: Date.now(),
          roomCode: code,
        };
        session.roomCode = code;
        session.lastSeenAt = Date.now();
        httpSessions.set(playerId, session);
      }
      onAttach?.(code, playerId);
    };

    const existingSlot = findRacerSlot(room.state, playerId);
    if (existingSlot) {
      existingSlot.connected = true;
      if (msg.playerName && msg.playerName.trim()) {
        existingSlot.name = playerName;
      }
      attachPlayer();
      deliverToPlayer(ws, playerId, {
        type: 'room:joined',
        room: room.state,
        yourSlot: existingSlot.slot,
      });
      broadcastRoom(room);
      return;
    }

    if (msg.type === 'room:rejoin') {
      deliverToPlayer(ws, playerId, {
        type: 'room:error',
        message: 'Session expired. Rejoin the room.',
      });
      return;
    }

    let assignedSlot: PlayerSlot | null = null;
    if (!room.state.players.P1) {
      assignedSlot = 'P1';
      room.state.players.P1 = createRacerState(playerId, playerName, 'P1');
    } else if (!room.state.players.P2) {
      assignedSlot = 'P2';
      room.state.players.P2 = createRacerState(playerId, playerName, 'P2');
    }

    if (!assignedSlot) {
      deliverToPlayer(ws, playerId, {
        type: 'room:error',
        message: `Room ${code} already has two racers connected.`,
      });
      return;
    }

    attachPlayer();
    deliverToPlayer(ws, playerId, {
      type: 'room:joined',
      room: room.state,
      yourSlot: assignedSlot,
    });
    broadcastRoom(room);
    return;
  }

  if (msg.type === 'race:selectTrack') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;
    const player = findRacerSlot(room.state, msg.playerId);
    if (!player || player.slot !== 'P1') return;
    if (room.state.status !== 'WAITING' && room.state.status !== 'FINISHED') return;
    if (msg.trackId in TRACKS) {
      room.state.trackId = msg.trackId;
      broadcastRoom(room);
    }
    return;
  }

  if (msg.type === 'race:start') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;
    const player = findRacerSlot(room.state, msg.playerId);
    if (!player) return;
    if (!room.state.players.P1 || !room.state.players.P2) return;
    if (room.state.status !== 'WAITING') return;
    startRaceCountdown(room);
    return;
  }

  if (msg.type === 'race:input') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;
    const player = findRacerSlot(room.state, msg.playerId);
    if (!player) return;

    const rawSteer = msg.input?.steer;
    const steer: -1 | 0 | 1 = rawSteer === -1 ? -1 : rawSteer === 1 ? 1 : 0;
    room.meta[player.slot].input = {
      steer,
      brake: Boolean(msg.input?.brake),
      nitro: Boolean(msg.input?.nitro),
    };
    return;
  }

  if (msg.type === 'race:rematch') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;
    const player = findRacerSlot(room.state, msg.playerId);
    if (!player || room.state.status !== 'FINISHED') return;
    if (!room.state.players.P1 || !room.state.players.P2) return;

    room.state.round += 1;
    startRaceCountdown(room);
    return;
  }

  if (msg.type === 'race:react') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;
    const player = findRacerSlot(room.state, msg.playerId);
    if (!player) return;

    const text = typeof msg.text === 'string' && ALLOWED_REACTIONS.has(msg.text) ? msg.text : null;
    if (!text) return;

    room.state.lastReaction = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fromSlot: player.slot,
      fromName: player.name,
      text,
      timestamp: Date.now(),
    };
    broadcastRoom(room);
    return;
  }

  if (msg.type === 'room:leave') {
    const code = normalizeCode(msg.code);
    const room = rooms.get(code);
    if (!room) return;

    room.sockets.delete(msg.playerId);
    room.httpPlayers.delete(msg.playerId);
    const httpSess = httpSessions.get(msg.playerId);
    if (httpSess && httpSess.roomCode === code) {
      httpSess.roomCode = null;
    }

    if (room.state.players.P1?.id === msg.playerId) {
      room.state.players.P1 = null;
    } else if (room.state.players.P2?.id === msg.playerId) {
      room.state.players.P2 = null;
    }

    onAttach?.(null, null);

    if (!room.state.players.P1 && !room.state.players.P2) {
      stopRoomTimers(room);
      rooms.delete(code);
      return;
    }

    stopRoomTimers(room);
    if (
      room.state.status === 'INTRO' ||
      room.state.status === 'COUNTDOWN' ||
      room.state.status === 'RACING'
    ) {
      room.state.status = 'WAITING';
      resetRacersForStart(room);
    }
    broadcastRoom(room);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = normalizeCode(req.params.code);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ exists: false, message: 'Room not found.' });
      return;
    }
    res.json({
      exists: true,
      code: room.state.code,
      status: room.state.status,
      hasOpenSeat: room.state.players.P2 === null || room.state.players.P1 === null,
      hostName: room.state.players.P1?.name ?? 'Racer',
    });
  });

  app.post('/api/session/message', (req, res) => {
    const msg = req.body as ClientMessage | undefined;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      res.status(400).json({ messages: [{ type: 'room:error', message: 'Invalid message format.' }] });
      return;
    }
    const playerId =
      'playerId' in msg && typeof msg.playerId === 'string' && msg.playerId ? msg.playerId : '';
    if (playerId) {
      const existing = httpSessions.get(playerId) ?? {
        queue: [],
        lastSeenAt: Date.now(),
        roomCode: null,
      };
      existing.lastSeenAt = Date.now();
      httpSessions.set(playerId, existing);
    }
    handleClientMessage(msg, null, playerId);
    const session = playerId ? httpSessions.get(playerId) : undefined;
    const messages = session ? session.queue.splice(0, session.queue.length) : [];
    res.json({ messages });
  });

  app.get('/api/session/poll', (req, res) => {
    const playerId = typeof req.query.playerId === 'string' ? req.query.playerId : '';
    if (!playerId) {
      res.json({ messages: [] });
      return;
    }
    const session = httpSessions.get(playerId) ?? {
      queue: [],
      lastSeenAt: Date.now(),
      roomCode: null,
    };
    session.lastSeenAt = Date.now();
    httpSessions.set(playerId, session);
    const messages = session.queue.splice(0, session.queue.length);
    res.json({ messages });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    let attachedRoomCode: string | null = null;
    let attachedPlayerId: string | null = null;
    let isAlive = true;

    ws.on('pong', () => {
      isAlive = true;
    });

    const heartbeat = setInterval(() => {
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 25000);

    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        sendJson(ws, { type: 'room:error', message: 'Invalid message format.' });
        return;
      }

      handleClientMessage(msg, ws, attachedPlayerId ?? '', (roomCode, playerId) => {
        attachedRoomCode = roomCode;
        attachedPlayerId = playerId;
      });
    });

    ws.on('close', () => {
      clearInterval(heartbeat);
      if (!attachedRoomCode || !attachedPlayerId) return;
      const room = rooms.get(attachedRoomCode);
      if (!room) return;

      if (room.sockets.get(attachedPlayerId) === ws) {
        room.sockets.delete(attachedPlayerId);
        const player = findRacerSlot(room.state, attachedPlayerId);
        if (player) {
          player.connected = false;
          room.meta[player.slot].input = { steer: 0, brake: false, nitro: false };
          broadcastRoom(room);
        }
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DuoGrid Race server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
