import Peer, { type DataConnection } from 'peerjs';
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
  resetRacersForStart,
  resolveCarCollision,
  sanitizeName,
  stepRacer,
  TICK_MS,
} from '../shared/raceEngine.ts';
import { TRACKS } from '../shared/tracks.ts';
import type { ClientMessage, PlayerSlot, RoomState, ServerMessage } from '../types/game.ts';

const PEER_PREFIX = 'duogrid-room-';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export interface P2PRoomHandle {
  send: (msg: ClientMessage) => void;
  destroy: () => void;
}

function cloneRoomState(state: RoomState): RoomState {
  return {
    ...state,
    scores: { ...state.scores },
    players: {
      P1: state.players.P1 ? { ...state.players.P1 } : null,
      P2: state.players.P2 ? { ...state.players.P2 } : null,
    },
    lastReaction: state.lastReaction ? { ...state.lastReaction } : null,
  };
}

export function createP2PRoom(
  hostPlayerId: string,
  hostPlayerName: string,
  onMessage: (msg: ServerMessage) => void,
  onConnectionDrop?: () => void,
): P2PRoomHandle {
  let destroyed = false;
  let peer: Peer | null = null;
  let guestConn: DataConnection | null = null;
  let guestPlayerId: string | null = null;
  let roomState: RoomState | null = null;
  const meta: Record<PlayerSlot, InternalRacerMeta> = {
    P1: { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 },
    P2: { input: { steer: 0, brake: false, nitro: false }, padBoostTimer: 0 },
  };
  let raceStartAt: number | null = null;
  let lastTickAt = Date.now();
  let introTimer: number | null = null;
  let countdownTimer: number | null = null;
  let loopTimer: number | null = null;
  let retries = 0;

  const stopTimers = () => {
    if (introTimer !== null) {
      window.clearInterval(introTimer);
      introTimer = null;
    }
    if (countdownTimer !== null) {
      window.clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (loopTimer !== null) {
      window.clearInterval(loopTimer);
      loopTimer = null;
    }
  };

  const broadcastState = () => {
    if (!roomState || destroyed) return;
    const snapshot = cloneRoomState(roomState);
    onMessage({ type: 'room:state', room: snapshot });
    if (guestConn && guestConn.open) {
      try {
        guestConn.send({ type: 'room:state', room: snapshot } satisfies ServerMessage);
      } catch {
        // Ignore transient send error
      }
    }
  };

  const beginCountdown = () => {
    if (!roomState || destroyed) return;
    roomState.status = 'COUNTDOWN';
    roomState.elapsedMs = 0;
    roomState.countdownValue = 3;
    broadcastState();

    countdownTimer = window.setInterval(() => {
      if (!roomState || destroyed || roomState.status !== 'COUNTDOWN') {
        stopTimers();
        return;
      }

      if (roomState.countdownValue > 1) {
        roomState.countdownValue -= 1;
        broadcastState();
        return;
      }

      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
      }

      roomState.countdownValue = 0;
      roomState.status = 'RACING';
      raceStartAt = Date.now();
      lastTickAt = raceStartAt;
      broadcastState();

      loopTimer = window.setInterval(() => {
        if (!roomState || destroyed || roomState.status !== 'RACING' || !raceStartAt) {
          stopTimers();
          return;
        }

        const now = Date.now();
        const dt = Math.min(0.05, Math.max(0.01, (now - lastTickAt) / 1000));
        lastTickAt = now;
        roomState.elapsedMs = now - raceStartAt;

        const p1 = roomState.players.P1;
        const p2 = roomState.players.P2;
        if (p1) {
          stepRacer(p1, p2, meta.P1, roomState.trackId, dt, now, raceStartAt);
        }
        if (p2) {
          stepRacer(p2, p1, meta.P2, roomState.trackId, dt, now, raceStartAt);
        }

        resolveCarCollision(roomState);

        if (checkRaceFinish(roomState)) {
          stopTimers();
        }

        broadcastState();
      }, TICK_MS);
    }, 700);
  };

  const startRaceCountdown = () => {
    if (!roomState || destroyed) return;
    stopTimers();
    resetRacersForStart(roomState, meta);
    roomState.status = 'INTRO';
    roomState.elapsedMs = 0;
    roomState.countdownValue = 3;
    const introStartedAt = Date.now();
    broadcastState();

    introTimer = window.setInterval(() => {
      if (!roomState || destroyed || roomState.status !== 'INTRO') {
        stopTimers();
        return;
      }
      const elapsed = Date.now() - introStartedAt;
      roomState.elapsedMs = Math.min(INTRO_DURATION_MS, elapsed);
      broadcastState();

      if (elapsed >= INTRO_DURATION_MS) {
        if (introTimer !== null) {
          window.clearInterval(introTimer);
          introTimer = null;
        }
        beginCountdown();
      }
    }, 100);
  };

  const handleMessage = (msg: ClientMessage, replyConn?: DataConnection) => {
    if (!roomState || destroyed) return;

    if (msg.type === 'ping') {
      if (replyConn?.open) {
        replyConn.send({ type: 'pong' } satisfies ServerMessage);
      }
      return;
    }

    if (msg.type === 'room:join' || msg.type === 'room:rejoin') {
      if (!replyConn) return;
      const pid = typeof msg.playerId === 'string' && msg.playerId ? msg.playerId : '';
      const name = sanitizeName(msg.playerName);
      if (!pid) {
        replyConn.send({
          type: 'room:error',
          message: 'Missing player identifier.',
        } satisfies ServerMessage);
        return;
      }

      const existing = findRacerSlot(roomState, pid);
      if (existing) {
        existing.connected = true;
        if (msg.playerName && msg.playerName.trim()) {
          existing.name = name;
        }
        guestConn = replyConn;
        guestPlayerId = pid;
        const snapshot = cloneRoomState(roomState);
        replyConn.send({
          type: 'room:joined',
          room: snapshot,
          yourSlot: existing.slot,
        } satisfies ServerMessage);
        broadcastState();
        return;
      }

      if (msg.type === 'room:rejoin') {
        replyConn.send({
          type: 'room:error',
          message: 'Session expired. Rejoin the room.',
        } satisfies ServerMessage);
        return;
      }

      let assignedSlot: PlayerSlot | null = null;
      if (!roomState.players.P1) {
        assignedSlot = 'P1';
        roomState.players.P1 = createRacerState(pid, name, 'P1');
      } else if (!roomState.players.P2) {
        assignedSlot = 'P2';
        roomState.players.P2 = createRacerState(pid, name, 'P2');
      }

      if (!assignedSlot) {
        replyConn.send({
          type: 'room:error',
          message: `Room ${roomState.code} already has two racers connected.`,
        } satisfies ServerMessage);
        return;
      }

      guestConn = replyConn;
      guestPlayerId = pid;
      const snapshot = cloneRoomState(roomState);
      replyConn.send({
        type: 'room:joined',
        room: snapshot,
        yourSlot: assignedSlot,
      } satisfies ServerMessage);
      broadcastState();
      return;
    }

    if (msg.type === 'race:selectTrack') {
      const player = findRacerSlot(roomState, msg.playerId);
      if (!player || player.slot !== 'P1') return;
      if (roomState.status !== 'WAITING' && roomState.status !== 'FINISHED') return;
      if (msg.trackId in TRACKS) {
        roomState.trackId = msg.trackId;
        broadcastState();
      }
      return;
    }

    if (msg.type === 'race:start') {
      const player = findRacerSlot(roomState, msg.playerId);
      if (!player) return;
      if (!roomState.players.P1 || !roomState.players.P2) return;
      if (roomState.status !== 'WAITING') return;
      startRaceCountdown();
      return;
    }

    if (msg.type === 'race:input') {
      const player = findRacerSlot(roomState, msg.playerId);
      if (!player) return;
      const rawSteer = msg.input?.steer;
      const steer: -1 | 0 | 1 = rawSteer === -1 ? -1 : rawSteer === 1 ? 1 : 0;
      meta[player.slot].input = {
        steer,
        brake: Boolean(msg.input?.brake),
        nitro: Boolean(msg.input?.nitro),
      };
      return;
    }

    if (msg.type === 'race:rematch') {
      const player = findRacerSlot(roomState, msg.playerId);
      if (!player || roomState.status !== 'FINISHED') return;
      if (!roomState.players.P1 || !roomState.players.P2) return;
      roomState.round += 1;
      startRaceCountdown();
      return;
    }

    if (msg.type === 'race:react') {
      const player = findRacerSlot(roomState, msg.playerId);
      if (!player) return;
      const text = typeof msg.text === 'string' && ALLOWED_REACTIONS.has(msg.text) ? msg.text : null;
      if (!text) return;
      roomState.lastReaction = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fromSlot: player.slot,
        fromName: player.name,
        text,
        timestamp: Date.now(),
      };
      broadcastState();
      return;
    }

    if (msg.type === 'room:leave') {
      if (msg.playerId === hostPlayerId) {
        if (guestConn && guestConn.open) {
          try {
            guestConn.send({
              type: 'room:closed',
              reason: 'Host left the race room.',
            } satisfies ServerMessage);
          } catch {
            // Ignore send error
          }
        }
        destroy();
        return;
      }

      if (roomState.players.P2?.id === msg.playerId) {
        roomState.players.P2 = null;
        guestPlayerId = null;
        guestConn = null;
        stopTimers();
        if (
          roomState.status === 'INTRO' ||
          roomState.status === 'COUNTDOWN' ||
          roomState.status === 'RACING'
        ) {
          roomState.status = 'WAITING';
          resetRacersForStart(roomState, meta);
        }
        broadcastState();
      }
    }
  };

  const bootPeer = () => {
    if (destroyed) return;
    const code = generateRandomRoomCode();
    const p = new Peer(`${PEER_PREFIX}${code}`, {
      debug: 0,
      secure: true,
      config: { iceServers: ICE_SERVERS },
    });
    peer = p;

    p.on('open', () => {
      if (destroyed) {
        p.destroy();
        return;
      }
      roomState = createInitialRoomState(code, hostPlayerId, sanitizeName(hostPlayerName));
      onMessage({
        type: 'room:joined',
        room: cloneRoomState(roomState),
        yourSlot: 'P1',
      });
    });

    p.on('connection', (conn) => {
      if (destroyed) {
        conn.close();
        return;
      }

      conn.on('data', (raw) => {
        if (!raw || typeof raw !== 'object') return;
        handleMessage(raw as ClientMessage, conn);
      });

      conn.on('close', () => {
        if (destroyed || !roomState) return;
        if (guestConn === conn && guestPlayerId) {
          const racer = findRacerSlot(roomState, guestPlayerId);
          if (racer) {
            racer.connected = false;
            meta[racer.slot].input = { steer: 0, brake: false, nitro: false };
            broadcastState();
          }
          guestConn = null;
        }
      });
    });

    p.on('error', (err) => {
      if (destroyed) return;
      const errType = (err as { type?: string }).type;
      if (errType === 'unavailable-id' && !roomState && retries < 3) {
        retries += 1;
        p.destroy();
        bootPeer();
        return;
      }
      if (!roomState) {
        onMessage({
          type: 'room:error',
          message: 'Could not open a peer room right now. Please try again.',
        });
        destroy();
      } else if (errType === 'network' || errType === 'server-error' || errType === 'socket-error') {
        onConnectionDrop?.();
      }
    });
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    stopTimers();
    try {
      guestConn?.close();
    } catch {
      // Ignore close error
    }
    guestConn = null;
    try {
      peer?.destroy();
    } catch {
      // Ignore destroy error
    }
    peer = null;
  };

  bootPeer();

  return {
    send: (msg: ClientMessage) => handleMessage(msg),
    destroy,
  };
}

export function joinP2PRoom(
  rawCode: string,
  playerId: string,
  playerName: string,
  onMessage: (msg: ServerMessage) => void,
): P2PRoomHandle {
  const code = normalizeCode(rawCode);
  let destroyed = false;
  let joined = false;
  let conn: DataConnection | null = null;
  const peer = new Peer({
    debug: 0,
    secure: true,
    config: { iceServers: ICE_SERVERS },
  });

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    try {
      conn?.close();
    } catch {
      // Ignore close error
    }
    conn = null;
    try {
      peer.destroy();
    } catch {
      // Ignore destroy error
    }
  };

  peer.on('open', () => {
    if (destroyed) return;
    const c = peer.connect(`${PEER_PREFIX}${code}`, {
      reliable: true,
      serialization: 'json',
    });
    conn = c;

    c.on('open', () => {
      if (destroyed) return;
      c.send({
        type: 'room:join',
        code,
        playerId,
        playerName: sanitizeName(playerName),
      } satisfies ClientMessage);
    });

    c.on('data', (raw) => {
      if (destroyed || !raw || typeof raw !== 'object') return;
      const msg = raw as ServerMessage;
      if (msg.type === 'room:joined') {
        joined = true;
      }
      onMessage(msg);
    });

    c.on('close', () => {
      if (destroyed) return;
      if (joined) {
        onMessage({ type: 'room:closed', reason: 'Host closed the race room.' });
      } else {
        onMessage({
          type: 'room:error',
          message: `Room ${code} was not found or closed.`,
        });
      }
      destroy();
    });

    c.on('error', () => {
      if (destroyed) return;
      if (!joined) {
        onMessage({
          type: 'room:error',
          message: `Could not connect to room ${code}. Check the code and try again.`,
        });
        destroy();
      }
    });
  });

  peer.on('error', (err) => {
    if (destroyed) return;
    const errType = (err as { type?: string }).type;
    if (errType === 'peer-unavailable') {
      onMessage({
        type: 'room:error',
        message: `Room ${code} was not found. Ask your opponent to check the code or create a new room.`,
      });
    } else if (!joined) {
      onMessage({
        type: 'room:error',
        message: 'Could not connect to peer network. Please check your connection and try again.',
      });
    }
    destroy();
  });

  return {
    send: (msg: ClientMessage) => {
      if (destroyed || !conn || !conn.open) return;
      try {
        conn.send(msg);
      } catch {
        // Ignore transient send error
      }
    },
    destroy,
  };
}
