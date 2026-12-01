import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Flame,
  LogOut,
  OctagonAlert,
  Play,
  RotateCcw,
  Share2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ConnectionStatus } from '../hooks/useMultiplayerSocket.ts';
import { TRACK_LIST, TRACKS } from '../shared/tracks.ts';
import type { CarInput, PlayerSlot, RoomState, TrackId } from '../types/game.ts';
import { type CameraViewMode, RaceCanvas } from './RaceCanvas.tsx';
import { TrackPreviewCanvas } from './TrackPreviewCanvas.tsx';

interface GameViewProps {
  room: RoomState;
  yourSlot: PlayerSlot;
  connectionStatus: ConnectionStatus;
  muted: boolean;
  onToggleMute: () => void;
  onSelectTrack: (trackId: TrackId) => void;
  onStartRace: () => void;
  onSendInput: (input: CarInput) => void;
  onVoteRematch: () => void;
  onLeaveRoom: () => void;
}

function formatClock(ms: number): string {
  const totalTenths = Math.max(0, Math.floor(ms / 100));
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`;
}

function tryAutoLandscape(): void {
  try {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    if (orientation && typeof orientation.lock === 'function') {
      orientation.lock('landscape').catch(() => {});
    }
  } catch {
    // Fallback handled automatically by CSS 90-degree landscape container
  }
}

export function GameView({
  room,
  yourSlot,
  connectionStatus,
  muted,
  onToggleMute,
  onSelectTrack,
  onStartRace,
  onSendInput,
  onVoteRematch,
  onLeaveRoom,
}: GameViewProps) {
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false,
  );
  const [isBrakePressed, setIsBrakePressed] = useState(false);
  const [cameraView, setCameraView] = useState<CameraViewMode>('cockpit');

  const cycleCameraView = useCallback(() => {
    setCameraView((prev) =>
      prev === 'cockpit' ? 'chase' : prev === 'chase' ? 'hood' : 'cockpit',
    );
  }, []);

  const steerPointersRef = useRef<
    Map<number, { anchorX: number; steer: -1 | 1; dragged: boolean }>
  >(new Map());
  const brakePointersRef = useRef<Set<number>>(new Set());
  const keyboardRef = useRef<{ left: boolean; right: boolean; brake: boolean }>({
    left: false,
    right: false,
    brake: false,
  });

  const opponentSlot: PlayerSlot = yourSlot === 'P1' ? 'P2' : 'P1';
  const selfPlayer = room.players[yourSlot];
  const opponentPlayer = room.players[opponentSlot];
  const track = TRACKS[room.trackId];

  const isGameActive =
    room.status === 'INTRO' ||
    room.status === 'COUNTDOWN' ||
    room.status === 'RACING' ||
    room.status === 'FINISHED';

  const inviteUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?room=${room.code}`
      : `/?room=${room.code}`;
  const canShareNative = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth);
    };
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  const syncControlInput = useCallback(
    (triggerNitro = false) => {
      let touchLeft = false;
      let touchRight = false;
      for (const entry of steerPointersRef.current.values()) {
        if (entry.steer < 0) touchLeft = true;
        if (entry.steer > 0) touchRight = true;
      }

      const leftActive = touchLeft || keyboardRef.current.left;
      const rightActive = touchRight || keyboardRef.current.right;
      const brakeActive = brakePointersRef.current.size > 0 || keyboardRef.current.brake;
      setIsBrakePressed(brakeActive);

      const steer: -1 | 0 | 1 = leftActive && !rightActive ? -1 : rightActive && !leftActive ? 1 : 0;
      onSendInput({
        steer,
        brake: brakeActive,
        nitro: triggerNitro,
      });
    },
    [onSendInput],
  );

  useEffect(() => {
    if (room.status !== 'RACING') {
      steerPointersRef.current.clear();
      brakePointersRef.current.clear();
      keyboardRef.current = { left: false, right: false, brake: false };
      setIsBrakePressed(false);
      onSendInput({ steer: 0, brake: false, nitro: false });
    }
  }, [room.status, onSendInput]);

  useEffect(() => {
    const handleBlur = () => {
      steerPointersRef.current.clear();
      brakePointersRef.current.clear();
      keyboardRef.current = { left: false, right: false, brake: false };
      syncControlInput(false);
    };
    window.addEventListener('blur', handleBlur);
    return () => window.removeEventListener('blur', handleBlur);
  }, [syncControlInput]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const k = e.key.toLowerCase();
      if ((k === 'c' || k === 'v') && (room.status === 'RACING' || room.status === 'COUNTDOWN')) {
        e.preventDefault();
        cycleCameraView();
        return;
      }
      if (room.status !== 'RACING') return;
      if (k === 'arrowleft' || k === 'a') {
        e.preventDefault();
        if (!keyboardRef.current.left) {
          keyboardRef.current.left = true;
          syncControlInput(false);
        }
      } else if (k === 'arrowright' || k === 'd') {
        e.preventDefault();
        if (!keyboardRef.current.right) {
          keyboardRef.current.right = true;
          syncControlInput(false);
        }
      } else if (k === 'arrowdown' || k === 's') {
        e.preventDefault();
        if (!keyboardRef.current.brake) {
          keyboardRef.current.brake = true;
          syncControlInput(false);
        }
      } else if (k === ' ' || k === 'arrowup' || k === 'w') {
        e.preventDefault();
        syncControlInput(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'arrowleft' || k === 'a') {
        keyboardRef.current.left = false;
        syncControlInput(false);
      } else if (k === 'arrowright' || k === 'd') {
        keyboardRef.current.right = false;
        syncControlInput(false);
      } else if (k === 'arrowdown' || k === 's') {
        keyboardRef.current.brake = false;
        syncControlInput(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [room.status, syncControlInput, cycleCameraView]);

  const handleCopy = async (type: 'code' | 'link') => {
    const text = type === 'code' ? room.code : inviteUrl;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleNativeShare = async () => {
    if (!canShareNative) {
      await handleCopy('link');
      return;
    }
    try {
      await navigator.share({
        title: 'Race me in DuoGrid!',
        text: `Tap this link to join my live multiplayer car race (${room.code}):`,
        url: inviteUrl,
      });
    } catch {
      // Dismissed
    }
  };

  const handleStartClick = () => {
    tryAutoLandscape();
    onStartRace();
  };

  const handleRematchClick = () => {
    tryAutoLandscape();
    onVoteRematch();
  };

  const handleNitroTap = () => {
    if (room.status !== 'RACING') return;
    if (!selfPlayer || selfPlayer.isNitroActive || selfPlayer.nitro < 100) return;
    syncControlInput(true);
  };

  const getVisualSteerCoord = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (isPortrait) {
      return {
        localX: e.clientY - rect.top,
        localWidth: Math.max(1, rect.height),
      };
    }
    return {
      localX: e.clientX - rect.left,
      localWidth: Math.max(1, rect.width),
    };
  };

  const handleExit = () => {
    try {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Ignore fullscreen exit errors
    }
    onLeaveRoom();
  };

  const p1Progress = room.players.P1
    ? Math.min(100, Math.round((room.players.P1.distance / track.length) * 100))
    : 0;
  const p2Progress = room.players.P2
    ? Math.min(100, Math.round((room.players.P2.distance / track.length) * 100))
    : 0;
  const selfKmh = selfPlayer ? Math.round(selfPlayer.speed * 0.36) : 0;
  const selfNitro = selfPlayer ? Math.max(0, Math.min(100, selfPlayer.nitro)) : 0;
  const isNitroActive = Boolean(selfPlayer?.isNitroActive);
  const isNitroReady = !isNitroActive && selfNitro >= 100;

  const selfDist = selfPlayer?.distance ?? 0;
  const oppDist = opponentPlayer?.distance ?? 0;
  const gapMeters = Math.round((selfDist - oppDist) / 14);
  const positionLabel = !opponentPlayer
    ? '1ST'
    : selfDist >= oppDist
      ? '1ST'
      : '2ND';
  const gapText = !opponentPlayer
    ? 'SOLO'
    : Math.abs(gapMeters) < 2
      ? 'EVEN'
      : gapMeters > 0
        ? `+${gapMeters}m`
        : `${gapMeters}m`;
  const remainingKm = Math.max(0, (track.length - selfDist) / 14000).toFixed(1);
  const selfPct = Math.min(100, Math.round((selfDist / track.length) * 100));

  const cameraLabel =
    cameraView === 'cockpit' ? 'Cockpit' : cameraView === 'chase' ? 'Chase' : 'Hood';

  const ringRadius = 31;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - selfNitro / 100);

  // -------------------------------------------------------------------------
  // ACTIVE RACE / COUNTDOWN / FINISHED: AUTO-ROTATED LANDSCAPE FULL-SCREEN
  // -------------------------------------------------------------------------
  if (isGameActive) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950 overflow-hidden select-none touch-none">
        <div
          style={
            isPortrait
              ? {
                  position: 'fixed',
                  top: '50%',
                  left: '50%',
                  width: '100dvh',
                  height: '100vw',
                  transform: 'translate(-50%, -50%) rotate(90deg)',
                }
              : undefined
          }
          className={
            isPortrait
              ? 'bg-slate-950 overflow-hidden select-none touch-none'
              : 'relative w-full h-full bg-slate-950 overflow-hidden select-none touch-none'
          }
        >
          <RaceCanvas room={room} yourSlot={yourSlot} cameraView={cameraView} fullScreen />

          {/* Dynamic Top Race Telemetry Bar (hidden during Victory Celebration cinema) */}
          {room.status !== 'FINISHED' ? (
            <div className="pointer-events-none absolute top-2.5 left-3 right-3 z-20 flex items-center justify-between gap-2.5">
              <div className="px-3 py-1.5 rounded-xl bg-slate-950/90 border border-white/15 text-white flex items-center gap-2.5">
                <span
                  className={`font-mono text-xs font-bold tabular-nums ${
                    positionLabel === '1ST' ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {positionLabel}
                </span>
                <span className="text-white/25" aria-hidden="true">
                  |
                </span>
                <span className="font-mono text-xs font-semibold tabular-nums text-slate-200">
                  {gapText}
                </span>
                <span className="text-white/25 hidden sm:inline" aria-hidden="true">
                  |
                </span>
                <span className="font-mono text-sm font-bold tabular-nums hidden sm:inline">
                  {selfKmh} <span className="text-[10px] font-normal text-slate-300">km/h</span>
                </span>
              </div>

              <div className="flex-1 max-w-md px-3 py-1.5 rounded-xl bg-slate-950/90 border border-white/15">
                <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-300 mb-1">
                  <span>{formatClock(room.elapsedMs)}</span>
                  <span>{selfPct}% · {remainingKm} km left</span>
                </div>
                <div className="relative h-2 rounded-full bg-white/15">
                  {room.players.P1 && (
                    <div
                      style={{ left: `calc(${p1Progress}% - 5px)` }}
                      className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-blue-500 border border-white"
                    />
                  )}
                  {room.players.P2 && (
                    <div
                      style={{ left: `calc(${p2Progress}% - 5px)` }}
                      className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-rose-500 border border-white"
                    />
                  )}
                </div>
              </div>

              <div className="pointer-events-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    cycleCameraView();
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  aria-label={`Switch camera view (current: ${cameraLabel})`}
                  title={`Camera: ${cameraLabel} (Press C)`}
                  className="h-10 px-3 rounded-xl bg-slate-950/90 border border-white/15 text-white inline-flex items-center gap-1.5 hover:bg-slate-900 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-sky-400 shrink-0" />
                  <span className="text-[11px] font-mono font-semibold tracking-tight">
                    {cameraLabel}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleMute();
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  aria-label={muted ? 'Unmute sound' : 'Mute sound'}
                  className="w-10 h-10 rounded-xl bg-slate-950/90 border border-white/15 text-white flex items-center justify-center hover:bg-slate-900 cursor-pointer"
                >
                  {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleExit();
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  aria-label="Leave race"
                  className="w-10 h-10 rounded-xl bg-slate-950/90 border border-white/15 text-white flex items-center justify-center hover:bg-slate-900 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div className="pointer-events-auto absolute top-8 right-3 z-40">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleMute();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                aria-label={muted ? 'Unmute sound' : 'Mute sound'}
                className="w-10 h-10 rounded-xl bg-slate-950/85 border border-white/15 text-white flex items-center justify-center hover:bg-slate-900 cursor-pointer"
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          )}

          {/* Invisible Full-Area Tap & Tap-and-Drag Steering + Brake + Nitro */}
          {room.status === 'RACING' && (
            <>
              <div
                aria-label="Touch left or right side, or tap and drag to steer"
                onPointerDown={(e) => {
                  e.preventDefault();
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // Ignore pointer capture errors
                  }
                  const { localX, localWidth } = getVisualSteerCoord(e);
                  const initialSteer: -1 | 1 = localX < localWidth / 2 ? -1 : 1;
                  steerPointersRef.current.set(e.pointerId, {
                    anchorX: localX,
                    steer: initialSteer,
                    dragged: false,
                  });
                  syncControlInput(false);
                }}
                onPointerMove={(e) => {
                  const entry = steerPointersRef.current.get(e.pointerId);
                  if (!entry) return;
                  const { localX } = getVisualSteerCoord(e);
                  const dx = localX - entry.anchorX;
                  if (Math.abs(dx) >= 10) {
                    const nextSteer: -1 | 1 = dx < 0 ? -1 : 1;
                    entry.dragged = true;
                    entry.anchorX = localX - Math.sign(dx) * 4;
                    if (entry.steer !== nextSteer) {
                      entry.steer = nextSteer;
                      syncControlInput(false);
                    }
                  }
                }}
                onPointerUp={(e) => {
                  if (steerPointersRef.current.delete(e.pointerId)) {
                    syncControlInput(false);
                  }
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {
                    // Ignore release errors
                  }
                }}
                onPointerCancel={(e) => {
                  if (steerPointersRef.current.delete(e.pointerId)) {
                    syncControlInput(false);
                  }
                }}
                className="absolute left-0 right-0 top-14 bottom-0 z-10 touch-none select-none"
              />

              {/* Brake Button */}
              <button
                type="button"
                aria-label="Brake"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  brakePointersRef.current.add(e.pointerId);
                  syncControlInput(false);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  brakePointersRef.current.delete(e.pointerId);
                  syncControlInput(false);
                }}
                onPointerCancel={(e) => {
                  e.stopPropagation();
                  brakePointersRef.current.delete(e.pointerId);
                  syncControlInput(false);
                }}
                onPointerLeave={(e) => {
                  if (brakePointersRef.current.has(e.pointerId)) {
                    brakePointersRef.current.delete(e.pointerId);
                    syncControlInput(false);
                  }
                }}
                onClick={(e) => e.stopPropagation()}
                className={`absolute bottom-6 right-[196px] sm:right-[212px] z-30 w-16 h-16 rounded-full border-2 flex flex-col items-center justify-center gap-0.5 touch-none select-none transition-transform duration-100 cursor-pointer ${
                  isBrakePressed
                    ? 'bg-rose-600 border-rose-300 text-white scale-95'
                    : 'bg-slate-950/70 border-white/30 text-white hover:bg-slate-900'
                }`}
              >
                <OctagonAlert className="w-5 h-5" />
                <span className="text-[9px] font-bold tracking-wide">BRAKE</span>
              </button>

              {/* Nitro Button with Circular Progress Ring Border (Icon unchanged: Flame) */}
              <button
                type="button"
                aria-label="Nitro Boost"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleNitroTap();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleNitroTap();
                }}
                className={`absolute bottom-6 right-28 sm:right-32 z-30 w-[72px] h-[72px] rounded-full flex items-center justify-center touch-none select-none transition-transform duration-100 cursor-pointer ${
                  isNitroActive
                    ? 'bg-amber-500 text-slate-950 scale-95'
                    : isNitroReady
                      ? 'bg-slate-950/80 text-white active:scale-95'
                      : 'bg-slate-950/65 text-slate-400'
                }`}
              >
                <svg
                  viewBox="0 0 72 72"
                  className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
                  aria-hidden="true"
                >
                  <circle
                    cx="36"
                    cy="36"
                    r={ringRadius}
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.18)"
                    strokeWidth="5"
                  />
                  <circle
                    cx="36"
                    cy="36"
                    r={ringRadius}
                    fill="none"
                    stroke={
                      isNitroActive ? '#FFFFFF' : isNitroReady ? '#10B981' : '#38BDF8'
                    }
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
                <Flame className="w-7 h-7 relative z-10" />
              </button>
            </>
          )}

          {/* Starting Grid Ready + 3-2-1-GO Countdown Overlay */}
          {(room.status === 'INTRO' || room.status === 'COUNTDOWN') && (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
              <div className="px-8 py-4 rounded-3xl bg-slate-950/88 border border-white/15 text-white text-center shadow-2xl">
                {room.status === 'INTRO' ? (
                  <p className="font-display text-2xl sm:text-3xl font-bold tracking-wide text-sky-300">
                    GET READY
                  </p>
                ) : (
                  <p className="font-display text-7xl font-extrabold tabular-nums">
                    {room.countdownValue > 0 ? room.countdownValue : 'GO'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Non-blocking Floating Celebration Controls (no comparison popup modal) */}
          {room.status === 'FINISHED' && (
            <div className="pointer-events-none absolute inset-x-0 bottom-7 z-40 flex items-center justify-center px-4">
              <div className="pointer-events-auto flex items-center gap-3">
                {room.players.P1 && room.players.P2 && (
                  <button
                    type="button"
                    onClick={handleRematchClick}
                    className="h-11 px-6 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-lg whitespace-nowrap shrink-0 transition-all cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Rematch</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExit}
                  className="h-11 px-5 rounded-xl bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-white/25 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-lg whitespace-nowrap shrink-0 transition-all cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Exit</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // PRE-RACE WAITING LOBBY: INVITE SECOND PHONE & START FOR BOTH
  // -------------------------------------------------------------------------
  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Room {room.code} · {connectionStatus === 'connected' ? 'Live' : 'Reconnecting...'}
            </p>
            <h1 className="font-display text-2xl font-bold text-slate-900 mt-1">
              {room.players.P2 ? 'Both Racers Connected' : 'Waiting for Second Phone'}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopy('code')}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedType === 'code' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="font-mono">{room.code}</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopy('link')}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedType === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedType === 'link' ? 'Link Copied' : 'Copy Link'}</span>
            </button>
            <button
              type="button"
              onClick={handleNativeShare}
              aria-label="Share invite"
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 inline-flex items-center justify-center cursor-pointer"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Driver Slots */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-3.5 h-3.5 rounded-sm bg-blue-600 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {room.players.P1?.name ?? 'Open Seat'}
                  {yourSlot === 'P1' ? ' (You)' : ''}
                </p>
                <p className="text-xs text-slate-500">Cobalt Racer</p>
              </div>
            </div>
            <span className="text-xs font-medium text-emerald-700">Ready</span>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-3.5 h-3.5 rounded-sm bg-rose-600 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {room.players.P2
                    ? `${room.players.P2.name}${yourSlot === 'P2' ? ' (You)' : ''}`
                    : 'Waiting for opponent...'}
                </p>
                <p className="text-xs text-slate-500">Vermilion Racer</p>
              </div>
            </div>
            <span className="text-xs font-medium text-slate-500">
              {room.players.P2 ? 'Ready' : 'Empty'}
            </span>
          </div>
        </div>

        {/* Series Scoreboard Strip (when rounds have been raced) */}
        {(room.scores.P1 > 0 || room.scores.P2 > 0 || room.scores.draws > 0) && (
          <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-mono tabular-nums">
            <span>Round {room.round}</span>
            <span>
              {room.players.P1?.name ?? 'P1'} {room.scores.P1} — {room.scores.P2}{' '}
              {room.players.P2?.name ?? 'P2'}
              {room.scores.draws > 0 ? ` (${room.scores.draws}D)` : ''}
            </span>
          </div>
        )}

        {/* Circuit Picker with Live Track Telemetry */}
        <div>
          <p className="text-xs font-semibold text-slate-700 mb-2">
            {yourSlot === 'P1' ? 'Select Circuit' : 'Circuit'}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {TRACK_LIST.map((t) => {
              const selected = room.trackId === t.id;
              const km = (t.length / 14000).toFixed(1);
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={yourSlot !== 'P1'}
                  onClick={() => onSelectTrack(t.id)}
                  className={`rounded-xl border text-left overflow-hidden transition-colors ${
                    selected
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
                  } ${yourSlot !== 'P1' ? 'cursor-default opacity-85' : 'cursor-pointer'}`}
                >
                  <div className="aspect-[16/9] w-full bg-slate-800 overflow-hidden">
                    <TrackPreviewCanvas trackId={t.id} className="w-full h-full block" />
                  </div>
                  <div className="p-3.5">
                    <p className="text-sm font-semibold">{t.name}</p>
                    <p className={`text-xs mt-0.5 ${selected ? 'text-slate-300' : 'text-slate-500'}`}>
                      {t.subtitle}
                    </p>
                    <p
                      className={`mt-2 text-[11px] font-mono tabular-nums ${
                        selected ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {km} km · {t.boostPads.length} pads · {t.obstacles.length} hazards
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Single-click Start for Both Players */}
        <div className="pt-2">
          <button
            type="button"
            disabled={!room.players.P1 || !room.players.P2}
            onClick={handleStartClick}
            className="w-full h-12 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>
              {room.players.P1 && room.players.P2
                ? 'Start Race Now (Auto-Rotates Both)'
                : 'Waiting for Brother to Join...'}
            </span>
          </button>
        </div>
      </div>
    </main>
  );
}
