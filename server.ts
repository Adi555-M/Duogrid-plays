import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { getRoadCenterOffset, TRACKS } from './src/shared/tracks.ts';
import type {
  CarInput,
  ClientMessage,
  PlayerSlot,
  RacerState,
  RoomState,
  ServerMessage,
  TrackId,
} from './src/types/game.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOWED_REACTIONS = new Set([
  'Nice pass!',
  'Catch me!',
  'Close race!',
  'Rematch?',
  'Good race!',
]);

const TICK_MS = 33; // 30Hz authoritative race physics loop
const CAR_HALF_WIDTH = 17;
const CAR_HALF_LENGTH = 30;
const BASE_TOP_SPEED = 620;
const NITRO_TOP_SPEED = 860;
const PAD_TOP_SPEED = 930;
const OFFROAD_TOP_SPEED = 360;
const BRAKE_TARGET_SPEED = 0;

interface InternalRacerMeta {
  input: CarInput;
  padBoostTimer: number;
}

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
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Racer';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 16);
  return cleaned || 'Racer';
}

function normalizeCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function createRacerState(id: string, name: string, slot: PlayerSlot): RacerState {
  return {
    id,
    name,
    slot,
    connected: true,
    readyForRematch: false,
    x: slot === 'P1' ? -56 : 56,
    distance: 0,
    vx: 0,
    speed: 0,
    heading: 0,
    nitro: 65,
    isNitroActive: false,
    isBoostingPad: false,
    isDrafting: false,
    isOffRoad: false,
    isBraking: false,
    hitCooldown: 0,
    stopTimer: 0,
    bumperHits: 0,
    boostCount: 0,
    finishTimeMs: null,
    topSpeedKmh: 0,
  };
}

function createInitialRoomState(code: string, creatorId: string, creatorName: string): RoomState {
  return {
    code,
    trackId: 'coastal',
    status: 'WAITING',
    countdownValue: 3,
    elapsedMs: 0,
    round: 1,
    winnerSlot: null,
    scores: { P1: 0, P2: 0, draws: 0 },
    players: {
      P1: createRacerState(creatorId, creatorName, 'P1'),
      P2: null,
    },
    lastReaction: null,
  };
}

function resetRacersForStart(room: ServerRoom): void {
  const { P1, P2 } = room.state.players;
  if (P1) {
    room.state.players.P1 = {
      ...createRacerState(P1.id, P1.name, 'P1'),
      connected: P1.connected,
      x: room.state.round % 2 === 1 ? -56 : 56,
    };
  }
  if (P2) {
    room.state.players.P2 = {
      ...createRacerState(P2.id, P2.name, 'P2'),
      connected: P2.connected,
      x: room.state.round % 2 === 1 ? 56 : -56,
    };
  }
  room.meta.P1 = { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 };
  room.meta.P2 = { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 };
  room.state.elapsedMs = 0;
  room.state.winnerSlot = null;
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

function findRacerSlot(room: RoomState, playerId: string): RacerState | null {
  if (room.players.P1?.id === playerId) return room.players.P1;
  if (room.players.P2?.id === playerId) return room.players.P2;
  return null;
}

function stepRacer(
  racer: RacerState,
  opponent: RacerState | null,
  meta: InternalRacerMeta,
  trackId: TrackId,
  dt: number,
  now: number,
  raceStartAt: number,
): void {
  const track = TRACKS[trackId];
  const prevDist = racer.distance;

  if (racer.hitCooldown > 0) {
    racer.hitCooldown = Math.max(0, racer.hitCooldown - dt);
  }
  if (meta.padBoostTimer > 0) {
    meta.padBoostTimer = Math.max(0, meta.padBoostTimer - dt);
  }

  // Bumper impact holds the car stopped for 2 full seconds
  if (racer.stopTimer > 0) {
    racer.stopTimer = Math.max(0, racer.stopTimer - dt);
    racer.speed = 0;
    racer.vx = 0;
    racer.heading = 0;
    racer.isNitroActive = false;
    racer.isBoostingPad = false;
    racer.isBraking = false;
    meta.input.nitro = false;
    return;
  }

  const roadCenter = getRoadCenterOffset(track, racer.distance);
  const lateralOffset = racer.x - roadCenter;
  const isOffRoad = Math.abs(lateralOffset) >= track.roadHalfWidth - 10;
  racer.isOffRoad = isOffRoad;

  // Slipstream drafting check
  let isDrafting = false;
  if (opponent) {
    const gap = opponent.distance - racer.distance;
    if (gap > 35 && gap < 210 && Math.abs(opponent.x - racer.x) < 48) {
      isDrafting = true;
    }
  }
  racer.isDrafting = isDrafting;

  // Nitro burst: must fill to 100, tapping/clicking drains it smoothly to 0, then refills
  if (!racer.isNitroActive && racer.nitro >= 100 && meta.input.nitro && !meta.input.brake) {
    racer.isNitroActive = true;
    racer.boostCount += 1;
    meta.input.nitro = false;
  }

  if (racer.isNitroActive) {
    racer.nitro = Math.max(0, racer.nitro - 62 * dt);
    if (racer.nitro <= 0) {
      racer.nitro = 0;
      racer.isNitroActive = false;
    }
  } else {
    racer.nitro = Math.min(100, racer.nitro + 22 * dt);
  }

  const nitroActive = racer.isNitroActive;
  racer.isBoostingPad = meta.padBoostTimer > 0;
  racer.isBraking = meta.input.brake;

  // Target speed calculation
  let targetSpeed = BASE_TOP_SPEED;
  if (meta.input.brake) {
    targetSpeed = BRAKE_TARGET_SPEED;
    racer.isNitroActive = false;
  } else if (isOffRoad) {
    targetSpeed = OFFROAD_TOP_SPEED;
  } else {
    if (racer.isBoostingPad) {
      targetSpeed = PAD_TOP_SPEED;
    } else if (nitroActive) {
      targetSpeed = NITRO_TOP_SPEED;
    }
    if (isDrafting) {
      targetSpeed += 65;
    }
  }

  // Smooth launch & acceleration / braking
  const accelRate = meta.input.brake
    ? 850
    : nitroActive || racer.isBoostingPad
      ? 660
      : racer.speed < 280
        ? 580
        : 340;
  if (racer.speed < targetSpeed) {
    racer.speed = Math.min(targetSpeed, racer.speed + accelRate * dt);
  } else {
    const decelRate = meta.input.brake ? 880 : isOffRoad ? 540 : 280;
    racer.speed = Math.max(targetSpeed, racer.speed - decelRate * dt);
  }

  // Steering physics
  const steerMaxVx = isOffRoad ? 270 : 410;
  const targetVx = meta.input.steer * steerMaxVx;
  const steerResponse = 14;
  racer.vx += (targetVx - racer.vx) * Math.min(1, steerResponse * dt);
  racer.x += racer.vx * dt;

  racer.heading = (racer.vx / steerMaxVx) * 0.24;

  // Advance distance first, then clamp cleanly against the guardrail at the updated distance
  racer.distance += racer.speed * dt;

  const maxOffset = track.roadHalfWidth + 8;
  const newRoadCenter = getRoadCenterOffset(track, racer.distance);
  if (racer.x < newRoadCenter - maxOffset) {
    racer.x = newRoadCenter - maxOffset;
    if (racer.vx < 0) {
      racer.vx = 0;
      racer.speed = Math.max(220, racer.speed * 0.985);
    }
  } else if (racer.x > newRoadCenter + maxOffset) {
    racer.x = newRoadCenter + maxOffset;
    if (racer.vx > 0) {
      racer.vx = 0;
      racer.speed = Math.max(220, racer.speed * 0.985);
    }
  }
  racer.isOffRoad = Math.abs(racer.x - newRoadCenter) >= track.roadHalfWidth - 10;

  // Track top speed in km/h
  const kmh = Math.round(racer.speed * 0.36);
  if (kmh > racer.topSpeedKmh) {
    racer.topSpeedKmh = kmh;
  }

  // Speed-Up Boost Pad detection (wide reliable trigger)
  for (const pad of track.boostPads) {
    if (pad.distance >= prevDist - 35 && pad.distance <= racer.distance + 35) {
      const padCenterX = getRoadCenterOffset(track, pad.distance) + pad.laneOffset * track.roadHalfWidth;
      if (Math.abs(racer.x - padCenterX) < pad.width * 0.72 + CAR_HALF_WIDTH) {
        if (meta.padBoostTimer < 1.2) {
          if (meta.padBoostTimer <= 0.1) {
            racer.boostCount += 1;
          }
          meta.padBoostTimer = 1.6;
          racer.speed = Math.max(racer.speed, 760);
          racer.nitro = Math.min(100, racer.nitro + 25);
        }
      }
    }
  }

  // Bumper & Oil Obstacle collision detection
  if (racer.hitCooldown <= 0) {
    for (const obs of track.obstacles) {
      if (Math.abs(racer.distance - obs.distance) < 28 + CAR_HALF_LENGTH * 0.45) {
        const obsX = getRoadCenterOffset(track, obs.distance) + obs.laneOffset * track.roadHalfWidth;
        if (Math.abs(racer.x - obsX) < obs.width * 0.55 + CAR_HALF_WIDTH * 0.85) {
          if (obs.kind === 'barrier') {
            // Bumper stops player for 2 full seconds
            racer.stopTimer = 2.0;
            racer.hitCooldown = 2.85;
            racer.bumperHits += 1;
            racer.speed = 0;
            racer.vx = 0;
            racer.isNitroActive = false;
            racer.isBraking = false;
            meta.padBoostTimer = 0;
          } else {
            // Oil slick reduces speed strongly
            racer.hitCooldown = 0.85;
            racer.speed = Math.max(150, racer.speed * 0.45);
            racer.vx += racer.x >= obsX ? 280 : -280;
          }
          break;
        }
      }
    }
  }

  // Finish line check
  if (racer.distance >= track.length && racer.finishTimeMs === null) {
    racer.distance = track.length;
    racer.finishTimeMs = Math.max(100, now - raceStartAt);
  }
}

const INTRO_DURATION_MS = 1200;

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

      // Car-to-car side bump resolution
      if (p1 && p2) {
        const distDiff = Math.abs(p1.distance - p2.distance);
        const latDiff = p1.x - p2.x;
        if (distDiff < CAR_HALF_LENGTH * 1.8 && Math.abs(latDiff) < CAR_HALF_WIDTH * 1.95) {
          const pushDir = latDiff >= 0 ? 1 : -1;
          const overlap = CAR_HALF_WIDTH * 1.95 - Math.abs(latDiff);
          p1.x += pushDir * (overlap * 0.55);
          p2.x -= pushDir * (overlap * 0.55);
          p1.vx += pushDir * 120;
          p2.vx -= pushDir * 120;

          const trackCfg = TRACKS[room.state.trackId];
          const maxOffset = trackCfg.roadHalfWidth + 8;
          const p1Center = getRoadCenterOffset(trackCfg, p1.distance);
          const p2Center = getRoadCenterOffset(trackCfg, p2.distance);
          p1.x = Math.max(p1Center - maxOffset, Math.min(p1Center + maxOffset, p1.x));
          p2.x = Math.max(p2Center - maxOffset, Math.min(p2Center + maxOffset, p2.x));
        }
      }

      // Check finish state
      const p1Finished = p1?.finishTimeMs !== null && p1?.finishTimeMs !== undefined;
      const p2Finished = p2?.finishTimeMs !== null && p2?.finishTimeMs !== undefined;

      if (p1Finished || p2Finished) {
        room.state.status = 'FINISHED';
        if (p1Finished && p2Finished && p1 && p2) {
          if (Math.abs((p1.finishTimeMs ?? 0) - (p2.finishTimeMs ?? 0)) < 25) {
            room.state.winnerSlot = 'DRAW';
            room.state.scores.draws += 1;
          } else if ((p1.finishTimeMs ?? 0) < (p2.finishTimeMs ?? 0)) {
            room.state.winnerSlot = 'P1';
            room.state.scores.P1 += 1;
          } else {
            room.state.winnerSlot = 'P2';
            room.state.scores.P2 += 1;
          }
        } else if (p1Finished) {
          room.state.winnerSlot = 'P1';
          room.state.scores.P1 += 1;
        } else if (p2Finished) {
          room.state.winnerSlot = 'P2';
          room.state.scores.P2 += 1;
        }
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
