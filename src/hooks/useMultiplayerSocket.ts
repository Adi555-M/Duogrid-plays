import { useCallback, useEffect, useRef, useState } from 'react';
import type { CarInput, ClientMessage, PlayerSlot, RoomState, ServerMessage, TrackId } from '../types/game.ts';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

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
  const activeRoomCodeRef = useRef<string | null>(null);
  const activePlayerNameRef = useRef<string>('Racer');
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const manualCloseRef = useRef<boolean>(false);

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

  const sendMessage = useCallback((msg: ClientMessage): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    ws.send(JSON.stringify(msg));
    return true;
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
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
    };

    ws.onmessage = (event) => {
      let data: ServerMessage;
      try {
        data = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }

      if (data.type === 'pong') return;

      if (data.type === 'room:joined') {
        setIsJoiningOrCreating(false);
        setError(null);
        setRoom(data.room);
        setYourSlot(data.yourSlot);
        activeRoomCodeRef.current = data.room.code;
        syncUrlRoomParam(data.room.code);
        return;
      }

      if (data.type === 'room:state') {
        setRoom(data.room);
        return;
      }

      if (data.type === 'room:closed') {
        setIsJoiningOrCreating(false);
        setRoom(null);
        setYourSlot(null);
        activeRoomCodeRef.current = null;
        syncUrlRoomParam(null);
        setError(data.reason);
        return;
      }

      if (data.type === 'room:error') {
        setIsJoiningOrCreating(false);
        setError(data.message);
      }
    };

    ws.onclose = () => {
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
  }, [syncUrlRoomParam]);

  useEffect(() => {
    manualCloseRef.current = false;
    connect();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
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
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect]);

  const createRoom = useCallback(
    (playerName: string) => {
      setError(null);
      activePlayerNameRef.current = playerName.trim() || 'Racer';
      setIsJoiningOrCreating(true);
      const sent = sendMessage({
        type: 'room:create',
        playerId: playerIdRef.current,
        playerName: activePlayerNameRef.current,
      });
      if (!sent) {
        setIsJoiningOrCreating(false);
        setError('Connecting to server... please try again in a moment.');
        connect();
      }
    },
    [connect, sendMessage],
  );

  const joinRoom = useCallback(
    (code: string, playerName: string) => {
      const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (normalized.length < 4) {
        setError('Please enter a valid 6-character room code.');
        return;
      }
      setError(null);
      activePlayerNameRef.current = playerName.trim() || 'Racer';
      setIsJoiningOrCreating(true);
      const sent = sendMessage({
        type: 'room:join',
        code: normalized,
        playerId: playerIdRef.current,
        playerName: activePlayerNameRef.current,
      });
      if (!sent) {
        setIsJoiningOrCreating(false);
        setError('Connecting to server... please try again in a moment.');
        connect();
      }
    },
    [connect, sendMessage],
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
    activeRoomCodeRef.current = null;
    setRoom(null);
    setYourSlot(null);
    setError(null);
    syncUrlRoomParam(null);
  }, [room, sendMessage, syncUrlRoomParam]);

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
