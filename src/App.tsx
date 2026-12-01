import { useEffect, useRef, useState } from 'react';
import { GameView } from './components/GameView.tsx';
import { Header } from './components/Header.tsx';
import { LobbyView } from './components/LobbyView.tsx';
import { useMultiplayerSocket } from './hooks/useMultiplayerSocket.ts';
import {
  playBoostSound,
  playBumpSound,
  playCountdownBeep,
  playFinishSound,
  playJoinSound,
} from './utils/sound.ts';

function getInitialInviteCode(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room');
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return cleaned.length >= 4 ? cleaned : null;
}

function getSavedName(): string {
  try {
    return window.localStorage.getItem('duogrid_player_name') ?? '';
  } catch {
    return '';
  }
}

export default function App() {
  const {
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
    leaveRoom,
    clearError,
  } = useMultiplayerSocket();

  const [playerName, setPlayerName] = useState<string>(getSavedName);
  const [muted, setMuted] = useState<boolean>(false);
  const [initialInviteCode] = useState<string | null>(getInitialInviteCode);

  const prevStatusRef = useRef<string | null>(null);
  const prevCountdownRef = useRef<number | null>(null);
  const prevOpponentJoinedRef = useRef<boolean>(false);
  const prevBoostRef = useRef<boolean>(false);
  const prevHitRef = useRef<number>(0);

  const handlePlayerNameChange = (name: string) => {
    setPlayerName(name);
    try {
      window.localStorage.setItem('duogrid_player_name', name);
    } catch {
      // Ignore storage failures
    }
  };

  useEffect(() => {
    if (!room || !yourSlot) {
      prevStatusRef.current = null;
      prevCountdownRef.current = null;
      prevOpponentJoinedRef.current = false;
      prevBoostRef.current = false;
      prevHitRef.current = 0;
      return;
    }

    const opponentSlot = yourSlot === 'P1' ? 'P2' : 'P1';
    const opponentPresent = Boolean(room.players[opponentSlot]);
    if (opponentPresent && !prevOpponentJoinedRef.current) {
      playJoinSound(muted);
    }
    prevOpponentJoinedRef.current = opponentPresent;

    if (room.status === 'COUNTDOWN' && prevCountdownRef.current !== room.countdownValue) {
      playCountdownBeep(false, muted);
    }
    prevCountdownRef.current = room.status === 'COUNTDOWN' ? room.countdownValue : null;

    if (room.status === 'RACING' && prevStatusRef.current === 'COUNTDOWN') {
      playCountdownBeep(true, muted);
    }

    const selfRacer = room.players[yourSlot];
    if (selfRacer) {
      const boosting = selfRacer.isBoostingPad || selfRacer.isNitroActive;
      if (boosting && !prevBoostRef.current) {
        playBoostSound(muted);
      }
      prevBoostRef.current = boosting;

      if (selfRacer.hitCooldown > prevHitRef.current + 0.2) {
        playBumpSound(muted);
      }
      prevHitRef.current = selfRacer.hitCooldown;
    }

    if (room.status === 'FINISHED' && prevStatusRef.current !== 'FINISHED') {
      playFinishSound(room.winnerSlot === yourSlot, muted);
    }

    prevStatusRef.current = room.status;
  }, [room, yourSlot, muted]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const hideTopHeader =
    room !== null &&
    (room.status === 'INTRO' ||
      room.status === 'COUNTDOWN' ||
      room.status === 'RACING' ||
      room.status === 'FINISHED');

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-slate-900">
      {!hideTopHeader && (
        <Header
          inRoom={Boolean(room)}
          roomCode={room?.code ?? null}
          connectionStatus={connectionStatus}
          muted={muted}
          onToggleMute={() => setMuted((m) => !m)}
          onLeaveRoom={leaveRoom}
          onScrollToSection={scrollToSection}
        />
      )}

      <div className="flex-1">
        {room && yourSlot ? (
          <GameView
            room={room}
            yourSlot={yourSlot}
            connectionStatus={connectionStatus}
            muted={muted}
            onToggleMute={() => setMuted((m) => !m)}
            onSelectTrack={selectTrack}
            onStartRace={startRace}
            onSendInput={sendInput}
            onVoteRematch={voteRematch}
            onLeaveRoom={leaveRoom}
          />
        ) : (
          <LobbyView
            connectionStatus={connectionStatus}
            initialInviteCode={initialInviteCode}
            playerName={playerName}
            onPlayerNameChange={handlePlayerNameChange}
            onCreateRoom={createRoom}
            onJoinRoom={joinRoom}
            isLoading={isJoiningOrCreating}
            error={error}
            onClearError={clearError}
          />
        )}
      </div>
    </div>
  );
}
