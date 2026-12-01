import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Flag, ShieldCheck, Smartphone, Wifi } from 'lucide-react';
import type { ConnectionStatus } from '../hooks/useMultiplayerSocket.ts';
import { TRACK_LIST } from '../shared/tracks.ts';
import type { TrackId } from '../types/game.ts';
import { TrackPreviewCanvas } from './TrackPreviewCanvas.tsx';

interface LobbyViewProps {
  connectionStatus: ConnectionStatus;
  initialInviteCode: string | null;
  playerName: string;
  onPlayerNameChange: (name: string) => void;
  onCreateRoom: (name: string) => void;
  onJoinRoom: (code: string, name: string) => void;
  isLoading: boolean;
  error: string | null;
  onClearError: () => void;
}

const HERO_IMAGE = '/src/assets/images/hero_race_duel_1795879816534.jpg';

const TRACK_ACCENTS: Record<TrackId, string> = {
  coastal: 'from-sky-600 to-emerald-500',
  canyon: 'from-amber-600 to-orange-500',
  speedway: 'from-blue-600 to-rose-600',
};

export function LobbyView({
  connectionStatus,
  initialInviteCode,
  playerName,
  onPlayerNameChange,
  onCreateRoom,
  onJoinRoom,
  isLoading,
  error,
  onClearError,
}: LobbyViewProps) {
  const [inviteCode, setInviteCode] = useState<string | null>(initialInviteCode);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(initialInviteCode ?? '');
  const [heroBroken, setHeroBroken] = useState(false);

  // If URL had a stale ?room= code that no longer exists on the server, clear it so Create Race Room shows immediately
  useEffect(() => {
    if (!initialInviteCode) return;
    let cancelled = false;
    const configuredApi = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim().replace(/\/+$/, '');
    const apiBase = configuredApi || window.location.origin;

    fetch(`${apiBase}/api/rooms/${encodeURIComponent(initialInviteCode)}`)
      .then(async (res) => {
        if (cancelled) return;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return;
        const data = (await res.json()) as { exists?: boolean };
        if (res.status === 404 || data.exists === false) {
          setInviteCode(null);
          setJoinCodeInput('');
          try {
            const url = new URL(window.location.href);
            url.searchParams.delete('room');
            window.history.replaceState({}, '', url.toString());
          } catch {
            // Ignore URL cleanup errors
          }
        }
      })
      .catch(() => {
        // Ignore network errors during invite preflight
      });

    return () => {
      cancelled = true;
    };
  }, [initialInviteCode]);

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    onClearError();
    onCreateRoom(playerName);
  };

  const handleJoinSubmit = (e: FormEvent) => {
    e.preventDefault();
    onClearError();
    onJoinRoom(joinCodeInput, playerName);
  };

  const handleAcceptInvite = (e: FormEvent) => {
    e.preventDefault();
    if (!inviteCode) return;
    onClearError();
    onJoinRoom(inviteCode, playerName);
  };

  const isConnected = connectionStatus === 'connected';

  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-12">
      {/* Hero Split: Entry Controls + Live GT Duel Photography */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
        {/* Left: Create / Join Room */}
        <section
          id="lobby-actions"
          className="lg:col-span-5 relative overflow-hidden bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-8 flex flex-col justify-between shadow-sm"
        >
          <div
            className="absolute top-0 inset-x-0 h-1 bg-blue-600"
            aria-hidden="true"
          />
          <div>
            <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-semibold mb-3 whitespace-nowrap">
              <span className="text-blue-600">Online Duel</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-600">2 Phones</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="text-rose-600">Live Cockpit</span>
            </div>

            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-[1.1] [text-wrap:balance]">
              Head-to-head racing <span className="text-blue-600">across two phones</span>
            </h1>

            <p className="mt-3 text-sm sm:text-[15px] text-slate-600 leading-relaxed">
              Create a private race room, share the code or invite link, and duel live in cockpit
              view.
            </p>

            {inviteCode ? (
              <div className="mt-5 space-y-4">
                <form onSubmit={handleAcceptInvite} className="space-y-4">
                  <div>
                    <label
                      htmlFor="player-name-input"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      Driver Name
                    </label>
                    <input
                      id="player-name-input"
                      type="text"
                      maxLength={16}
                      enterKeyHint="go"
                      value={playerName}
                      onChange={(e) => {
                        onPlayerNameChange(e.target.value);
                        if (error) onClearError();
                      }}
                      placeholder="Enter your name (e.g., Sam)"
                      className="w-full h-12 px-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-base placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 transition-colors"
                    />
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-start justify-between gap-3"
                    >
                      <span>{error}</span>
                      <button
                        type="button"
                        onClick={onClearError}
                        className="text-xs font-semibold text-rose-700 hover:text-rose-900 underline shrink-0 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200">
                    <p className="text-sm font-semibold text-slate-900">Race Invite Ready</p>
                    <p className="text-xs text-slate-500 mt-0.5 mb-3">
                      Tap below to join room{' '}
                      <span className="font-mono font-semibold text-slate-800">{inviteCode}</span>
                    </p>

                    <button
                      type="submit"
                      disabled={isLoading}
                      className="w-full h-12 px-6 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
                    >
                      <span>{isLoading ? 'Joining Grid...' : `Join Race ${inviteCode}`}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </form>

                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    setInviteCode(null);
                    setJoinCodeInput('');
                    onClearError();
                    onCreateRoom(playerName);
                  }}
                  className="w-full h-11 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>Create New Race Room Instead</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <form onSubmit={handleCreateSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="player-name-input"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      Driver Name
                    </label>
                    <input
                      id="player-name-input"
                      type="text"
                      maxLength={16}
                      enterKeyHint="go"
                      value={playerName}
                      onChange={(e) => {
                        onPlayerNameChange(e.target.value);
                        if (error) onClearError();
                      }}
                      placeholder="Enter your name (e.g., Sam)"
                      className="w-full h-12 px-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-base placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 transition-colors"
                    />
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-start justify-between gap-3"
                    >
                      <span>{error}</span>
                      <button
                        type="button"
                        onClick={onClearError}
                        className="text-xs font-semibold text-rose-700 hover:text-rose-900 underline shrink-0 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full h-12 px-6 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
                  >
                    <span>{isLoading ? 'Creating Room...' : 'Create Race Room'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>

                <div className="relative flex items-center py-0.5">
                  <div className="flex-grow border-t border-slate-200" />
                  <span className="px-3 text-xs font-medium text-slate-400">
                    or join with a room code
                  </span>
                  <div className="flex-grow border-t border-slate-200" />
                </div>

                <form onSubmit={handleJoinSubmit} className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    inputMode="text"
                    autoCapitalize="characters"
                    autoComplete="off"
                    maxLength={6}
                    value={joinCodeInput}
                    onChange={(e) => {
                      setJoinCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                      if (error) onClearError();
                    }}
                    placeholder="ROOM CODE"
                    aria-label="6-character room code"
                    className="sm:flex-1 h-12 px-4 rounded-xl bg-slate-50 border border-slate-200 font-mono text-base font-semibold tracking-[0.2em] text-center text-slate-900 placeholder:text-slate-400 placeholder:tracking-normal placeholder:font-sans placeholder:font-normal focus:bg-white focus:outline-none focus:ring-2 focus:ring-rose-600 focus:border-rose-600 transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={isLoading || joinCodeInput.length < 4}
                    className="h-12 px-6 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-40 text-white font-semibold text-sm whitespace-nowrap shrink-0 transition-all cursor-pointer"
                  >
                    Join Race
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  isConnected
                    ? 'bg-emerald-500'
                    : connectionStatus === 'disconnected'
                      ? 'bg-rose-500'
                      : 'bg-amber-500 animate-pulse'
                }`}
                aria-hidden="true"
              />
              <span>
                {isConnected
                  ? 'Multiplayer server connected'
                  : connectionStatus === 'reconnecting'
                    ? 'Reconnecting to server...'
                    : connectionStatus === 'disconnected'
                      ? 'Server offline — tap Create to retry'
                      : 'Connecting to server...'}
              </span>
            </div>
            <span className="font-mono tabular-nums text-slate-400">30Hz Live</span>
          </div>
        </section>

        {/* Right: Classy Full-Bleed Motorsport Showcase Image */}
        <section className="lg:col-span-7 relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 min-h-[280px] sm:min-h-[360px] flex flex-col justify-end shadow-sm">
          {!heroBroken ? (
            <img
              src={HERO_IMAGE}
              alt="Cobalt blue and vermilion crimson GT race cars speeding side-by-side on a sunlit coastal circuit"
              referrerPolicy="no-referrer"
              onError={() => setHeroBroken(true)}
              className="absolute inset-0 w-full h-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-slate-900 via-blue-950 to-rose-950" />
          )}

          <div
            className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/45 to-transparent"
            aria-hidden="true"
          />

          <div className="relative z-10 p-6 sm:p-8 text-white">
            <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-slate-200 mb-2">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-500" aria-hidden="true" />
                Player 1 · Cobalt GT
              </span>
              <span className="text-slate-400" aria-hidden="true">
                vs
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" aria-hidden="true" />
                Player 2 · Vermilion GT
              </span>
            </div>

            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
              Driver Cockpit + Overhead Sky View
            </h2>
            <p className="mt-1.5 text-sm text-slate-200 max-w-xl leading-relaxed">
              Full-screen landscape steering, live dashboard gauges, road speed pads, and Nitro
              bursts synced across both devices.
            </p>
          </div>
        </section>
      </div>

      {/* Featured Circuits Gallery */}
      <section id="circuits" className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-blue-600">Championship Tracks</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 mt-1">
              Three Scenic Circuits
            </h2>
          </div>
          <p className="text-sm text-slate-600">
            Broad high-speed asphalt built for 2-minute endurance duels.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {TRACK_LIST.map((track) => {
            const km = (track.length / 14000).toFixed(1);
            return (
              <article
                key={track.id}
                className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col shadow-xs"
              >
                <div className="relative aspect-[4/3] bg-slate-900 overflow-hidden">
                  <TrackPreviewCanvas trackId={track.id} className="w-full h-full block" />
                  <div
                    className={`absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r ${TRACK_ACCENTS[track.id]}`}
                    aria-hidden="true"
                  />
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-display text-lg font-bold text-slate-900">{track.name}</h3>
                    <p className="text-sm text-slate-600 mt-1 leading-relaxed">{track.subtitle}</p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2 text-xs font-mono tabular-nums text-slate-500">
                    <span>{km} km</span>
                    <span aria-hidden="true">·</span>
                    <span>{track.boostPads.length} boost pads</span>
                    <span aria-hidden="true">·</span>
                    <span>{track.obstacles.length} hazards</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* How Two Phones Connect + Match Rules */}
      <section
        id="how-to-connect"
        className="bg-slate-950 text-white rounded-2xl border border-slate-800 p-6 sm:p-8 lg:p-10 space-y-8"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-amber-400">Quick Setup</p>
            <h2 className="font-display text-2xl font-bold text-white mt-1">
              Connect and Race in Three Steps
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-400">
            Touch or drag left and right on mobile, or use arrow keys and WASD on desktop.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="p-5 rounded-xl bg-white/5 border border-white/10">
            <div className="w-10 h-10 rounded-xl bg-blue-600/20 text-blue-400 flex items-center justify-center mb-4">
              <Smartphone className="w-5 h-5" />
            </div>
            <h3 className="text-base font-semibold text-white">01. Create a Room</h3>
            <p className="text-sm text-slate-300 mt-1.5 leading-relaxed">
              Enter your driver name and create a private race room on your phone.
            </p>
          </div>

          <div className="p-5 rounded-xl bg-white/5 border border-white/10">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center mb-4">
              <Wifi className="w-5 h-5" />
            </div>
            <h3 className="text-base font-semibold text-white">02. Share Code or Link</h3>
            <p className="text-sm text-slate-300 mt-1.5 leading-relaxed">
              Send the direct invite link or 6-character code to your brother over any chat app.
            </p>
          </div>

          <div className="p-5 rounded-xl bg-white/5 border border-white/10">
            <div className="w-10 h-10 rounded-xl bg-rose-500/20 text-rose-400 flex items-center justify-center mb-4">
              <Flag className="w-5 h-5" />
            </div>
            <h3 className="text-base font-semibold text-white">03. Start Instantly</h3>
            <p className="text-sm text-slate-300 mt-1.5 leading-relaxed">
              One tap starts the race and switches both phones straight into landscape cockpit view.
            </p>
          </div>
        </div>

        <div
          id="game-rules"
          className="pt-6 border-t border-white/10 flex flex-col sm:flex-row sm:items-center gap-3 text-xs sm:text-sm text-slate-300"
        >
          <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
          <p className="leading-relaxed">
            Race Rules: Hit emerald boost pads for instant speed, draft behind your rival to build
            slipstream pace, fire Nitro once the ring charges, and steer clear of orange barriers
            that halt your car for 2 seconds.
          </p>
        </div>
      </section>
    </main>
  );
}
