import { useCallback, useEffect, useRef, useState } from 'react';
import type { CarInput, ClientMessage, PlayerSlot, RoomState, ServerMessage, TrackId } from '../types/game.ts';
import { createP2PRoom, joinP2PRoom, type P2PRoomHandle } from '../utils/p2pRoomClient.ts';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
type TransportMode = 'ws' | 'http' | 'p2p';

function getServerOrigins(): { apiBase: string; wsUrl: string } {
  const configuredApi = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim().replace(/\/+$/, '');
  const configuredWs = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();

  if (typeof window === 'undefined') {
    return { apiBase: configuredApi || '', wsUrl: configuredWs || '' };
  }

  const apiBase = configuredApi || window.location.origin;
  if (configuredWs) {
    return { apiBase, wsUrl: configuredWs };
  }

  try {
    const parsed = new URL(apiBase);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return { apiBase, wsUrl: `${wsProtocol}//${parsed.host}/ws` };
  } catch {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return { apiBase: '', wsUrl: `${protocol}//${window.location.host}/ws` };
  }
}

function getOrCreatePlayerId(): string {
  const storageKey = 'duogrid_player_id';
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `p_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(storageKey, generated);
    return generated;
  } catch {
    return `p_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function useMultiplayerSocket() {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [room, setRoom] = useState<RoomState | null>(null);
  const [yourSlot, setYourSlot] = useState<PlayerSlot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isJoiningOrCreating, setIsJoiningOrCreating] = useState(false);

  const playerIdRef = useRef<string>(getOrCreatePlayerId());
  const wsRef = useRef<WebSocket | null>(null);
  const p2pHandleRef = useRef<P2PRoomHandle | null>(null);
  const transportModeRef = useRef<TransportMode>('ws');
  const roomStatusRef = useRef<RoomState['status'] | null>(null);
  const activeRoomCodeRef = useRef<string | null>(null);
  const activePlayerNameRef = useRef<string>('Racer');
  const pendingActionRef = useRef<ClientMessage | null>(null);
  const actionTimeoutRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pollInFlightRef = useRef<boolean>(false);
  const reconnectAttemptRef = useRef<number>(0);
  const wsFailureCountRef = useRef<number>(0);
  const manualCloseRef = useRef<boolean>(false);

  const clearActionTimeout = useCallback(() => {
    if (actionTimeoutRef.current) {
      window.clearTimeout(actionTimeoutRef.current);
      actionTimeoutRef.current = null;
    }
  }, []);

  const syncUrlRoomParam = useCallback((code: string | null) => {
    try {
      const url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore history errors
    }
  }, []);

  const handleServerMessage = useCallback(
    (data: ServerMessage) => {
      if (data.type === 'pong') return;

      if (data.type === 'room:joined') {
        clearActionTimeout();
        setIsJoiningOrCreating(false);
        setError(null);
        roomStatusRef.current = data.room.status;
        setRoom(data.room);
        setYourSlot(data.yourSlot);
        activeRoomCodeRef.current = data.room.code;
        syncUrlRoomParam(data.room.code);
        return;
      }

      if (data.type === 'room:state') {
        roomStatusRef.current = data.room.status;
        setRoom(data.room);
        return;
      }

      if (data.type === 'room:closed') {
        clearActionTimeout();
        setIsJoiningOrCreating(false);
        roomStatusRef.current = null;
        setRoom(null);
        setYourSlot(null);
        activeRoomCodeRef.current = null;
        syncUrlRoomParam(null);
        setError(data.reason);
        return;
      }

      if (data.type === 'room:error') {
        clearActionTimeout();
        setIsJoiningOrCreating(false);
        setError(data.message);
      }
    },
    [clearActionTimeout, syncUrlRoomParam],
  );

  const sendViaHttp = useCallback(
    async (msg: ClientMessage): Promise<boolean> => {
      const { apiBase } = getServerOrigins();
      try {
        const res = await fetch(`${apiBase}/api/session/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msg),
        });
        if (!res.ok) return false;
        const json = (await res.json()) as { messages?: ServerMessage[] };
        if (Array.isArray(json.messages)) {
          for (const item of json.messages) {
            handleServerMessage(item);
          }
        }
        return true;
      } catch {
        return false;
      }
    },
    [handleServerMessage],
  );

  const stopHttpPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startHttpPolling = useCallback(() => {
    stopHttpPolling();
    const { apiBase } = getServerOrigins();

    const tick = async () => {
      if (manualCloseRef.current || transportModeRef.current !== 'http') return;
      if (!pollInFlightRef.current && (activeRoomCodeRef.current || pendingActionRef.current)) {
        pollInFlightRef.current = true;
        try {
          const res = await fetch(
            `${apiBase}/api/session/poll?playerId=${encodeURIComponent(playerIdRef.current)}`,
          );
          if (res.ok) {
            const json = (await res.json()) as { messages?: ServerMessage[] };
            if (Array.isArray(json.messages)) {
              for (const item of json.messages) {
                handleServerMessage(item);
              }
            }
            setConnectionStatus('connected');
          }
        } catch {
          // Transient poll failure; keep retrying
        } finally {
          pollInFlightRef.current = false;
        }
      }

      const activeRace =
        roomStatusRef.current === 'INTRO' ||
        roomStatusRef.current === 'COUNTDOWN' ||
        roomStatusRef.current === 'RACING';
      const nextDelay = activeRace ? 65 : 420;
      pollTimerRef.current = window.setTimeout(tick, nextDelay);
    };

    pollTimerRef.current = window.setTimeout(tick, 120);
  }, [handleServerMessage, stopHttpPolling]);

  const startP2PAction = useCallback(
    (msg: ClientMessage) => {
      if (msg.type === 'room:create') {
        p2pHandleRef.current?.destroy();
        p2pHandleRef.current = createP2PRoom(
          msg.playerId,
          msg.playerName,
          handleServerMessage,
          () => setConnectionStatus('reconnecting'),
        );
        return;
      }
      if (msg.type === 'room:join') {
        p2pHandleRef.current?.destroy();
        p2pHandleRef.current = joinP2PRoom(
          msg.code,
          msg.playerId,
          msg.playerName,
          handleServerMessage,
        );
        return;
      }
      p2pHandleRef.current?.send(msg);
    },
    [handleServerMessage],
  );

  const sendMessage = useCallback(
    (msg: ClientMessage): boolean => {
      if (transportModeRef.current === 'p2p') {
        startP2PAction(msg);
        return true;
      }
      if (transportModeRef.current === 'http') {
        void sendViaHttp(msg);
        return true;
      }
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      ws.send(JSON.stringify(msg));
      return true;
    },
    [sendViaHttp, startP2PAction],
  );

  const probeHttpFallback = useCallback(async (): Promise<boolean> => {
    const { apiBase } = getServerOrigins();
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${apiBase}/api/health`, { signal: controller.signal });
      window.clearTimeout(timer);
      if (!res.ok) return false;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) return false;
      const data = (await res.json()) as { ok?: boolean };
      return Boolean(data.ok);
    } catch {
      return false;
    }
  }, []);

  const connect = useCallback(() => {
    if (transportModeRef.current === 'p2p') {
      setConnectionStatus('connected');
      return;
    }
    if (transportModeRef.current === 'http') {
      setConnectionStatus('connected');
      startHttpPolling();
      return;
    }

    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const { wsUrl } = getServerOrigins();
    if (!wsUrl) {
      setConnectionStatus('disconnected');
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      setConnectionStatus('disconnected');
      return;
    }
    wsRef.current = ws;
    let openedOnce = false;

    const connectGuardTimer = window.setTimeout(() => {
      if (!openedOnce && ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    }, 3500);

    ws.onopen = () => {
      window.clearTimeout(connectGuardTimer);
      openedOnce = true;
      wsFailureCountRef.current = 0;
      reconnectAttemptRef.current = 0;
      transportModeRef.current = 'ws';
      setConnectionStatus('connected');

      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
      }
      pingTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);

      if (activeRoomCodeRef.current) {
        ws.send(
          JSON.stringify({
            type: 'room:rejoin',
            code: activeRoomCodeRef.current,
            playerId: playerIdRef.current,
            playerName: activePlayerNameRef.current,
          } satisfies ClientMessage),
        );
      }

      if (pendingActionRef.current) {
        const queued = pendingActionRef.current;
        pendingActionRef.current = null;
        ws.send(JSON.stringify(queued));
      }
    };

    ws.onmessage = (event) => {
      let data: ServerMessage;
      try {
        data = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      handleServerMessage(data);
    };

    ws.onclose = () => {
      window.clearTimeout(connectGuardTimer);
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (manualCloseRef.current) {
        setConnectionStatus('disconnected');
        return;
      }

      if (!openedOnce) {
        wsFailureCountRef.current += 1;
      }

      // If WebSocket failed before opening (e.g. proxy blocked /ws or static host), probe HTTP fallback
      if (!openedOnce && wsFailureCountRef.current >= 1) {
        void (async () => {
          const httpOk = await probeHttpFallback();
          if (manualCloseRef.current) return;

          if (httpOk) {
            transportModeRef.current = 'http';
            setConnectionStatus('connected');
            startHttpPolling();

            if (activeRoomCodeRef.current) {
              void sendViaHttp({
                type: 'room:rejoin',
                code: activeRoomCodeRef.current,
                playerId: playerIdRef.current,
                playerName: activePlayerNameRef.current,
              });
            }
            if (pendingActionRef.current) {
              const queued = pendingActionRef.current;
              pendingActionRef.current = null;
              void sendViaHttp(queued);
            }
            return;
          }

          // Static host without Node backend (e.g. Vercel, Netlify, GitHub Pages): switch seamlessly to WebRTC P2P mode
          transportModeRef.current = 'p2p';
          setConnectionStatus('connected');
          if (pendingActionRef.current) {
            const queued = pendingActionRef.current;
            pendingActionRef.current = null;
            startP2PAction(queued);
          }
        })();
        return;
      }

      setConnectionStatus('reconnecting');
      const delay = Math.min(1000 * 1.5 ** reconnectAttemptRef.current, 6000);
      reconnectAttemptRef.current += 1;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      reconnectTimerRef.current = window.setTimeout(() => {
        connect();
      }, delay);
    };

    ws.onerror = () => {
      // Handled by onclose
    };
  }, [handleServerMessage, probeHttpFallback, sendViaHttp, startHttpPolling, startP2PAction]);

  useEffect(() => {
    manualCloseRef.current = false;
    connect();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (transportModeRef.current === 'p2p') {
          setConnectionStatus('connected');
          return;
        }
        if (transportModeRef.current === 'http') {
          startHttpPolling();
          return;
        }
        const ws = wsRef.current;
        if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          setConnectionStatus('reconnecting');
          connect();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      manualCloseRef.current = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearActionTimeout();
      stopHttpPolling();
      p2pHandleRef.current?.destroy();
      p2pHandleRef.current = null;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [clearActionTimeout, connect, startHttpPolling, stopHttpPolling]);

  const queueOrSendJoinAction = useCallback(
    (msg: ClientMessage) => {
      setError(null);
      setIsJoiningOrCreating(true);
      clearActionTimeout();
      const timeoutMs = transportModeRef.current === 'p2p' ? 14000 : 12000;
      actionTimeoutRef.current = window.setTimeout(() => {
        pendingActionRef.current = null;
        if (transportModeRef.current === 'p2p') {
          p2pHandleRef.current?.destroy();
          p2pHandleRef.current = null;
        }
        setIsJoiningOrCreating(false);
        setError('Connection took too long. Please tap again.');
      }, timeoutMs);

      if (sendMessage(msg)) {
        return;
      }

      // Socket is still connecting or probing: queue action and connect
      pendingActionRef.current = msg;
      if (connectionStatus === 'disconnected') {
        setConnectionStatus('connecting');
      }
      wsFailureCountRef.current = 0;
      connect();
    },
    [clearActionTimeout, connect, connectionStatus, sendMessage],
  );

  const createRoom = useCallback(
    (playerName: string) => {
      activePlayerNameRef.current = playerName.trim() || 'Racer';
      queueOrSendJoinAction({
        type: 'room:create',
        playerId: playerIdRef.current,
        playerName: activePlayerNameRef.current,
      });
    },
    [queueOrSendJoinAction],
  );

  const joinRoom = useCallback(
    (code: string, playerName: string) => {
      const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (normalized.length < 4) {
        setError('Please enter a valid 6-character room code.');
        return;
      }
      activePlayerNameRef.current = playerName.trim() || 'Racer';
      queueOrSendJoinAction({
        type: 'room:join',
        code: normalized,
        playerId: playerIdRef.current,
        playerName: activePlayerNameRef.current,
      });
    },
    [queueOrSendJoinAction],
  );

  const selectTrack = useCallback(
    (trackId: TrackId) => {
      if (!room) return;
      sendMessage({
        type: 'race:selectTrack',
        code: room.code,
        playerId: playerIdRef.current,
        trackId,
      });
    },
    [room, sendMessage],
  );

  const startRace = useCallback(() => {
    if (!room) return;
    sendMessage({
      type: 'race:start',
      code: room.code,
      playerId: playerIdRef.current,
    });
  }, [room, sendMessage]);

  const sendInput = useCallback(
    (input: CarInput) => {
      if (!room) return;
      sendMessage({
        type: 'race:input',
        code: room.code,
        playerId: playerIdRef.current,
        input,
      });
    },
    [room, sendMessage],
  );

  const voteRematch = useCallback(() => {
    if (!room) return;
    sendMessage({
      type: 'race:rematch',
      code: room.code,
      playerId: playerIdRef.current,
    });
  }, [room, sendMessage]);

  const sendReaction = useCallback(
    (text: string) => {
      if (!room) return;
      sendMessage({
        type: 'race:react',
        code: room.code,
        playerId: playerIdRef.current,
        text,
      });
    },
    [room, sendMessage],
  );

  const leaveRoom = useCallback(() => {
    if (room) {
      sendMessage({
        type: 'room:leave',
        code: room.code,
        playerId: playerIdRef.current,
      });
    }
    p2pHandleRef.current?.destroy();
    p2pHandleRef.current = null;
    activeRoomCodeRef.current = null;
    roomStatusRef.current = null;
    pendingActionRef.current = null;
    clearActionTimeout();
    setIsJoiningOrCreating(false);
    setRoom(null);
    setYourSlot(null);
    setError(null);
    syncUrlRoomParam(null);
  }, [clearActionTimeout, room, sendMessage, syncUrlRoomParam]);

  const clearError = useCallback(() => setError(null), []);

  return {
    playerId: playerIdRef.current,
    connectionStatus,
    room,
    yourSlot,
    error,
    isJoiningOrCreating,
    createRoom,
    joinRoom,
    selectTrack,
    startRace,
    sendInput,
    voteRematch,
    sendReaction,
    leaveRoom,
    clearError,
  };
}

