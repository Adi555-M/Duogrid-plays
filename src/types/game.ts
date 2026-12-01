export type TrackId = 'coastal' | 'canyon' | 'speedway';
export type PlayerSlot = 'P1' | 'P2';
export type RaceStatus = 'WAITING' | 'INTRO' | 'COUNTDOWN' | 'RACING' | 'FINISHED';

export interface CarInput {
  steer: -1 | 0 | 1;
  brake: boolean;
  nitro: boolean;
}

export interface RacerState {
  id: string;
  name: string;
  slot: PlayerSlot;
  connected: boolean;
  readyForRematch: boolean;
  x: number;
  distance: number;
  vx: number;
  speed: number;
  heading: number;
  nitro: number;
  isNitroActive: boolean;
  isBoostingPad: boolean;
  isDrafting: boolean;
  isOffRoad: boolean;
  isBraking: boolean;
  hitCooldown: number;
  stopTimer: number;
  bumperHits: number;
  boostCount: number;
  finishTimeMs: number | null;
  topSpeedKmh: number;
}

export interface ReactionEvent {
  id: string;
  fromSlot: PlayerSlot;
  fromName: string;
  text: string;
  timestamp: number;
}

export interface RoomState {
  code: string;
  trackId: TrackId;
  status: RaceStatus;
  countdownValue: number;
  elapsedMs: number;
  round: number;
  winnerSlot: PlayerSlot | 'DRAW' | null;
  scores: {
    P1: number;
    P2: number;
    draws: number;
  };
  players: {
    P1: RacerState | null;
    P2: RacerState | null;
  };
  lastReaction: ReactionEvent | null;
}

export type ClientMessage =
  | { type: 'room:create'; playerId: string; playerName: string }
  | { type: 'room:join'; code: string; playerId: string; playerName: string }
  | { type: 'room:rejoin'; code: string; playerId: string; playerName: string }
  | { type: 'room:leave'; code: string; playerId: string }
  | { type: 'race:selectTrack'; code: string; playerId: string; trackId: TrackId }
  | { type: 'race:start'; code: string; playerId: string }
  | { type: 'race:input'; code: string; playerId: string; input: CarInput }
  | { type: 'race:rematch'; code: string; playerId: string }
  | { type: 'race:react'; code: string; playerId: string; text: string }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'room:joined'; room: RoomState; yourSlot: PlayerSlot }
  | { type: 'room:state'; room: RoomState }
  | { type: 'room:closed'; reason: string }
  | { type: 'room:error'; message: string }
  | { type: 'pong' };
