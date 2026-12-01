import type { ConnectionStatus } from '../hooks/useMultiplayerSocket.ts';

interface HeaderProps {
  inRoom: boolean;
  roomCode: string | null;
  connectionStatus: ConnectionStatus;
  muted: boolean;
  onToggleMute: () => void;
  onLeaveRoom: () => void;
  onScrollToSection: (id: string) => void;
}

export function Header({
  inRoom,
  roomCode,
  connectionStatus,
  muted,
  onToggleMute,
  onLeaveRoom,
  onScrollToSection,
}: HeaderProps) {
  const statusLabel =
    connectionStatus === 'connected'
      ? 'Live'
      : connectionStatus === 'reconnecting'
        ? 'Reconnecting'
        : connectionStatus === 'disconnected'
          ? 'Offline'
          : 'Connecting';

  return (
    <header className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur-md text-white">
      <div className="max-w-6xl mx-auto h-14 px-4 sm:px-6 flex items-center justify-between gap-8">
        <a
          href="/"
          onClick={(e) => {
            if (inRoom) {
              e.preventDefault();
              onLeaveRoom();
            }
          }}
          className="font-display text-lg sm:text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          DuoGrid
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
          {inRoom ? (
            <>
              <span className="font-mono text-xs text-slate-300 whitespace-nowrap shrink-0">
                Room {roomCode}
              </span>
              <button
                type="button"
                onClick={onToggleMute}
                className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {muted ? 'Sound Off' : 'Sound On'}
              </button>
              <span className="text-xs text-emerald-400 whitespace-nowrap shrink-0">
                {statusLabel}
              </span>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onScrollToSection('circuits')}
                className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Circuits
              </button>
              <button
                type="button"
                onClick={() => onScrollToSection('how-to-connect')}
                className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                How to Connect
              </button>
              <button
                type="button"
                onClick={() => onScrollToSection('game-rules')}
                className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Match Rules
              </button>
              <button
                type="button"
                onClick={onToggleMute}
                className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {muted ? 'Sound Off' : 'Sound On'}
              </button>
            </>
          )}
        </nav>

        <div className="flex items-center shrink-0">
          {inRoom ? (
            <button
              type="button"
              onClick={onLeaveRoom}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Leave Room
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onToggleMute}
                className="md:hidden min-h-[40px] px-3 py-2 text-xs font-medium text-slate-200 bg-white/10 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                {muted ? 'Sound Off' : 'Sound On'}
              </button>
              <button
                type="button"
                onClick={() => onScrollToSection('lobby-actions')}
                className="hidden md:inline-flex items-center min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Start Race
              </button>
            </>
          )}
        </div>
      </div>
      <div
        className="h-[2px] w-full bg-gradient-to-r from-blue-600 via-amber-500 to-rose-600"
        aria-hidden="true"
      />
    </header>
  );
}
