import type { TrackId } from '../types/game.ts';

export interface TrackBoostPad {
  id: number;
  distance: number;
  laneOffset: number;
  width: number;
}

export interface TrackObstacle {
  id: number;
  distance: number;
  laneOffset: number;
  width: number;
  kind: 'barrier' | 'oil';
}

export interface TrackCurveSegment {
  start: number;
  end: number;
  amplitude: number;
  freq: number;
}

export interface TrackConfig {
  id: TrackId;
  name: string;
  subtitle: string;
  length: number;
  roadHalfWidth: number;
  theme: {
    turf: string;
    turfStripe: string;
    shoulder: string;
    asphalt: string;
    asphaltEdge: string;
    curbA: string;
    curbB: string;
  };
  curves: TrackCurveSegment[];
  boostPads: TrackBoostPad[];
  obstacles: TrackObstacle[];
}

function buildCurves(trackLength: number, baseAmp: number, baseFreq: number, seed: number): TrackCurveSegment[] {
  const segments: TrackCurveSegment[] = [];
  const count = 12;
  const usable = trackLength - 1800;
  const segLen = usable / count;
  for (let i = 0; i < count; i += 1) {
    const start = Math.round(900 + i * segLen);
    const end = Math.round(start + segLen - 250);
    const dir = (i + seed) % 2 === 0 ? 1 : -1;
    const amp = dir * (baseAmp + ((i * 23) % 45));
    const freq = baseFreq + ((i * 3) % 4) * 0.00012;
    segments.push({ start, end, amplitude: amp, freq });
  }
  return segments;
}

function buildBoostPads(count: number, trackLength: number, seed: number): TrackBoostPad[] {
  const pads: TrackBoostPad[] = [];
  const spacing = (trackLength - 1400) / count;
  const laneChoices = [-0.65, 0, 0.65, -0.35, 0.35];
  for (let i = 0; i < count; i += 1) {
    const distance = Math.round(650 + i * spacing + ((i * 137 + seed) % 180));
    const laneOffset = laneChoices[(i + seed) % laneChoices.length];
    pads.push({
      id: i + 1,
      distance,
      laneOffset,
      width: 84,
    });
  }
  return pads;
}

function buildObstacles(count: number, trackLength: number, seed: number): TrackObstacle[] {
  const obstacles: TrackObstacle[] = [];
  const spacing = (trackLength - 1600) / count;
  const lanes = [-0.72, 0.72, -0.25, 0.25, -0.52, 0.52, 0];
  for (let i = 0; i < count; i += 1) {
    // Offset by +280 from boost pads so bumpers and speed pads stay clearly separated
    const distance = Math.round(950 + i * spacing + ((i * 97 + seed * 31) % 150));
    const laneOffset = lanes[(i * 3 + seed) % lanes.length];
    obstacles.push({
      id: i + 1,
      distance,
      laneOffset,
      width: 66,
      kind: 'barrier',
    });
  }
  return obstacles;
}

export const TRACKS: Record<TrackId, TrackConfig> = {
  coastal: {
    id: 'coastal',
    name: 'Coastal Sprint',
    subtitle: 'Broad highway bends · ~2 min endurance sprint',
    length: 72000,
    roadHalfWidth: 235,
    theme: {
      turf: '#22C55E',
      turfStripe: '#16A34A',
      shoulder: '#FDE68A',
      asphalt: '#2E3440',
      asphaltEdge: '#373E4C',
      curbA: '#EF4444',
      curbB: '#FFFFFF',
    },
    curves: buildCurves(72000, 125, 0.0011, 0),
    boostPads: buildBoostPads(60, 72000, 1),
    obstacles: buildObstacles(52, 72000, 2),
  },
  canyon: {
    id: 'canyon',
    name: 'Canyon Switchback',
    subtitle: 'Sweeping canyon curves · ~2+ min technical duel',
    length: 78000,
    roadHalfWidth: 215,
    theme: {
      turf: '#F6C87A',
      turfStripe: '#EAB308',
      shoulder: '#F59E0B',
      asphalt: '#2E3440',
      asphaltEdge: '#373E4C',
      curbA: '#EA580C',
      curbB: '#FACC15',
    },
    curves: buildCurves(78000, 160, 0.00135, 1),
    boostPads: buildBoostPads(62, 78000, 4),
    obstacles: buildObstacles(58, 78000, 5),
  },
  speedway: {
    id: 'speedway',
    name: 'Grand Speedway',
    subtitle: 'Extra-broad pro circuit · ~2+ min Nitro marathon',
    length: 84000,
    roadHalfWidth: 252,
    theme: {
      turf: '#14532D',
      turfStripe: '#166534',
      shoulder: '#1E3A8A',
      asphalt: '#262B35',
      asphaltEdge: '#303744',
      curbA: '#2563EB',
      curbB: '#FFFFFF',
    },
    curves: buildCurves(84000, 95, 0.0009, 2),
    boostPads: buildBoostPads(72, 84000, 7),
    obstacles: buildObstacles(56, 84000, 8),
  },
};

export const TRACK_LIST: TrackConfig[] = [TRACKS.coastal, TRACKS.canyon, TRACKS.speedway];

export function getRoadCenterOffset(track: TrackConfig, distance: number): number {
  let offset = 0;
  for (const seg of track.curves) {
    if (distance <= seg.start || distance >= seg.end) continue;
    const span = seg.end - seg.start;
    const t = (distance - seg.start) / span;
    const envelope = Math.sin(Math.PI * t) ** 2;
    offset += envelope * seg.amplitude * Math.sin((distance - seg.start) * seg.freq);
  }
  return offset;
}
