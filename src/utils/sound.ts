let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return null;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  freq: number,
  duration: number,
  type: OscillatorType,
  gainPeak: number,
  delay = 0,
  freqEnd?: number,
): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd) {
      osc.frequency.exponentialRampToValueAtTime(freqEnd, now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // Ignore audio errors
  }
}

export function playCountdownBeep(isGo: boolean, muted: boolean): void {
  if (muted) return;
  if (isGo) {
    playTone(880, 0.28, 'triangle', 0.11);
  } else {
    playTone(440, 0.14, 'sine', 0.08);
  }
}

export function playBoostSound(muted: boolean): void {
  if (muted) return;
  playTone(280, 0.22, 'sawtooth', 0.05, 0, 740);
}

export function playBumpSound(muted: boolean): void {
  if (muted) return;
  playTone(160, 0.18, 'square', 0.07, 0, 65);
}

export function playJoinSound(muted: boolean): void {
  if (muted) return;
  playTone(500, 0.1, 'sine', 0.07, 0);
  playTone(680, 0.14, 'sine', 0.07, 0.08);
}

export function playFinishSound(isWinner: boolean, muted: boolean): void {
  if (muted) return;
  if (isWinner) {
    playTone(523.25, 0.13, 'triangle', 0.09, 0);
    playTone(659.25, 0.13, 'triangle', 0.09, 0.09);
    playTone(783.99, 0.16, 'triangle', 0.1, 0.18);
    playTone(1046.5, 0.34, 'triangle', 0.11, 0.28);
  } else {
    playTone(392, 0.15, 'sine', 0.07, 0);
    playTone(329.63, 0.24, 'sine', 0.07, 0.12);
  }
}
