import { useEffect, useRef } from 'react';
import { getRoadCenterOffset, TRACKS, type TrackConfig } from '../shared/tracks.ts';
import type { PlayerSlot, RacerState, RoomState } from '../types/game.ts';

export type CameraViewMode = 'cockpit' | 'chase' | 'hood';

interface RaceCanvasProps {
  room: RoomState;
  yourSlot: PlayerSlot;
  cameraView?: CameraViewMode;
  fullScreen?: boolean;
}

export interface RenderCar {
  x: number;
  distance: number;
  vx: number;
  heading: number;
  speed: number;
  nitro: number;
  isNitroActive: boolean;
  isBoostingPad: boolean;
  isDrafting: boolean;
  isOffRoad: boolean;
  isBraking: boolean;
  hitCooldown: number;
  stopTimer: number;
}

export interface DriverPose {
  lookToward: number; // -1 = looking left, 0 = forward, +1 = looking right
  thumbRaise: number; // 0..1 thumbs-up gesture progress
  celebrate?: number; // 0..1 double-arm victory celebration progress
}

export interface CarStuntState {
  jumpY: number; // upward offset in car-local px
  roll: number; // roll tilt in radians
  spinPhase: number; // 0..1 full 360 horizontal spin
}

interface BoostParticle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

const BOOST_PARTICLE_COLORS = ['#22D3EE', '#22C55E', '#67E8F9', '#34D399', '#FFFFFF'];
const BOOST_PARTICLE_POOL_SIZE = 32;

interface ConfettiPiece {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  size: number;
  color: string;
}

const CONFETTI_COLORS = ['#FACC15', '#38BDF8', '#FB7185', '#34D399', '#A78BFA', '#FFFFFF'];
const CONFETTI_POOL_SIZE = 48;
const CONFETTI_POOL: ConfettiPiece[] = Array.from({ length: CONFETTI_POOL_SIZE }, (_, i) => ({
  active: false,
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  rot: 0,
  vrot: 0,
  size: 5,
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
}));

interface RoadSlicePoint {
  sy: number;
  scale: number;
  d: number;
  cx: number;
  rW: number;
  shW: number;
  curbW: number;
}

const ROAD_SLICE_COUNT = 36;
const ROAD_SLICE_POOL: RoadSlicePoint[] = Array.from({ length: ROAD_SLICE_COUNT + 1 }, () => ({
  sy: 0,
  scale: 0,
  d: 0,
  cx: 0,
  rW: 0,
  shW: 0,
  curbW: 0,
}));

type DrawableKind = 'prop' | 'bumper' | 'oil' | 'startLine' | 'finishArch' | 'car';

interface PooledDrawable {
  z: number;
  kind: DrawableKind;
  sx: number;
  sy: number;
  scale: number;
  side: number;
  propIdx: number;
  trackId: TrackConfig['id'];
  cxNear: number;
  syNear: number;
  halfWNear: number;
  cxFar: number;
  syFar: number;
  halfWFar: number;
  width: number;
  carSlot: PlayerSlot;
  carRender: RenderCar | null;
  carLabel: string;
  poseLook: number;
  poseThumb: number;
  poseCelebrate: number;
  hasPose: boolean;
  stuntJumpY: number;
  stuntRoll: number;
  stuntSpin: number;
}

const DRAWABLE_POOL_SIZE = 128;
const DRAWABLE_POOL: PooledDrawable[] = Array.from({ length: DRAWABLE_POOL_SIZE }, () => ({
  z: 0,
  kind: 'prop',
  sx: 0,
  sy: 0,
  scale: 0,
  side: 1,
  propIdx: 0,
  trackId: 'coastal',
  cxNear: 0,
  syNear: 0,
  halfWNear: 0,
  cxFar: 0,
  syFar: 0,
  halfWFar: 0,
  width: 0,
  carSlot: 'P1',
  carRender: null,
  carLabel: '',
  poseLook: 0,
  poseThumb: 0,
  poseCelebrate: 0,
  hasPose: false,
  stuntJumpY: 0,
  stuntRoll: 0,
  stuntSpin: 0,
}));

const VISIBLE_PAD_POOL_SIZE = 32;
const VISIBLE_PAD_POOL: number[] = new Array(VISIBLE_PAD_POOL_SIZE).fill(0);

interface BackdropCacheEntry {
  canvas: HTMLCanvasElement;
  trackId: TrackConfig['id'];
  width: number;
  horizonY: number;
  dpr: number;
}

const BACKDROP_PARALLAX_PAD = 160;
const BACKDROP_CACHE = new Map<string, BackdropCacheEntry>();

export function drawRearPerspectiveCar(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  scale: number,
  car: RenderCar,
  slot: PlayerSlot,
  label: string,
  timeSec: number,
  driverPose?: DriverPose,
  stunt?: CarStuntState,
): void {
  if (scale < 0.04) return;
  const bodyColor = slot === 'P1' ? '#2563EB' : '#E11D48';
  const darkColor = slot === 'P1' ? '#1E40AF' : '#9F1239';
  const stripeColor = slot === 'P1' ? '#93C5FD' : '#FDA4AF';

  const jumpY = stunt?.jumpY ?? 0;
  const roll = stunt?.roll ?? 0;
  const spinPhase = stunt?.spinPhase ?? 0;
  const spinCos = Math.cos(spinPhase * Math.PI * 2);
  const isFrontFacing = spinCos < 0;
  const spinScaleX = spinPhase > 0.001 ? Math.max(0.24, Math.abs(spinCos)) : 1;

  ctx.save();
  ctx.translate(sx, sy);
  ctx.scale(scale, scale);

  if ((car.stopTimer > 0 || car.hitCooldown > 0.35) && Math.floor(timeSec * 18) % 2 === 0) {
    ctx.globalAlpha = 0.68;
  }

  // Ground shadow stays anchored to the asphalt and shrinks slightly during jumps
  const shadowScale = 1 / (1 + Math.max(0, jumpY) * 0.014);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.beginPath();
  ctx.ellipse(0, 2, 54 * shadowScale, 14 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Apply stunt jump, roll banking, and 360-degree spin transform to the car body
  ctx.translate(0, -jumpY);
  if (roll !== 0) {
    ctx.rotate(roll);
  }
  if (spinScaleX !== 1) {
    ctx.scale(spinScaleX, 1);
  }

  // Subtle cyan/green speed glow aura when crossing a Speed Booster or Nitro
  if (car.isBoostingPad || car.isNitroActive) {
    ctx.save();
    ctx.fillStyle = car.isBoostingPad
      ? 'rgba(34, 211, 238, 0.24)'
      : 'rgba(245, 158, 11, 0.20)';
    ctx.beginPath();
    ctx.ellipse(0, -28, 58, 36, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = car.isBoostingPad
      ? 'rgba(52, 211, 153, 0.55)'
      : 'rgba(251, 191, 36, 0.48)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-46, -42);
    ctx.lineTo(-68, -22);
    ctx.moveTo(46, -42);
    ctx.lineTo(68, -22);
    ctx.stroke();
    ctx.restore();
  }

  // Tires
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.roundRect(-48, -22, 16, 24, 4);
  ctx.roundRect(32, -22, 16, 24, 4);
  ctx.fill();

  // Lower bumper
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.roundRect(-44, -22, 88, 16, 5);
  ctx.fill();

  // Main body
  ctx.fillStyle = bodyColor;
  ctx.beginPath();
  ctx.moveTo(-44, -18);
  ctx.lineTo(-38, -42);
  ctx.lineTo(38, -42);
  ctx.lineTo(44, -18);
  ctx.closePath();
  ctx.fill();

  // Center racing stripe
  ctx.fillStyle = stripeColor;
  ctx.fillRect(-7, -42, 14, 24);

  // Cabin & windshield
  ctx.fillStyle = darkColor;
  ctx.beginPath();
  ctx.moveTo(-30, -42);
  ctx.lineTo(-22, -62);
  ctx.lineTo(22, -62);
  ctx.lineTo(30, -42);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = driverPose ? 'rgba(15, 23, 42, 0.72)' : '#0F172A';
  ctx.beginPath();
  ctx.moveTo(-24, -44);
  ctx.lineTo(-18, -58);
  ctx.lineTo(18, -58);
  ctx.lineTo(24, -44);
  ctx.closePath();
  ctx.fill();

  // Visible Driver inside the cockpit (intro countdown or victory celebration)
  if (driverPose) {
    const lookShift = Math.max(-1, Math.min(1, driverPose.lookToward)) * 5.2;

    // Driver racing suit shoulders
    ctx.fillStyle = slot === 'P1' ? '#1D4ED8' : '#BE123C';
    ctx.beginPath();
    ctx.roundRect(-14, -49, 28, 9, 4);
    ctx.fill();

    // Driver neck & helmet
    const helmetX = lookShift * 0.4;
    const helmetY = -58;
    ctx.fillStyle = slot === 'P1' ? '#EFF6FF' : '#FFF1F2';
    ctx.beginPath();
    ctx.arc(helmetX, helmetY, 9.5, 0, Math.PI * 2);
    ctx.fill();

    // Helmet racing stripe
    ctx.fillStyle = slot === 'P1' ? '#2563EB' : '#E11D48';
    ctx.fillRect(helmetX - 2, helmetY - 9.5, 4, 7);

    // Visor (turns toward rival!)
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.roundRect(helmetX - 5.5 + lookShift * 0.65, helmetY - 3, 11, 5.5, 2.5);
    ctx.fill();

    // Double-arm Victory Celebration wave
    const celebrate = driverPose.celebrate ?? 0;
    if (celebrate > 0.05) {
      const raise = Math.min(1, celebrate);
      const waveSwing = Math.sin(timeSec * 12) * 4.5 * raise;
      ctx.save();
      for (const armSide of [-1, 1]) {
        const handX = armSide * (22 + raise * 10) + waveSwing * 0.6;
        const handY = -48 - raise * 27 + (armSide < 0 ? waveSwing * 0.4 : -waveSwing * 0.4);

        ctx.strokeStyle = slot === 'P1' ? '#2563EB' : '#E11D48';
        ctx.lineWidth = 6.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(armSide * 10, -45);
        ctx.lineTo(handX, handY + 4);
        ctx.stroke();

        // White racing glove fist
        ctx.fillStyle = '#F8FAFC';
        ctx.strokeStyle = '#0F172A';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(handX - 5.5, handY - 5, 11, 10, 3.5);
        ctx.fill();
        ctx.stroke();
      }
      if (raise > 0.6) {
        ctx.strokeStyle = '#FDE047';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(0, -84);
        ctx.lineTo(0, -76);
        ctx.moveTo(-14, -79);
        ctx.lineTo(-9, -73);
        ctx.moveTo(14, -79);
        ctx.lineTo(9, -73);
        ctx.stroke();
      }
      ctx.restore();
    } else if (driverPose.thumbRaise > 0.05) {
      // Gloved Thumbs-Up gesture (raised clearly above/beside cabin)
      const raise = Math.min(1, driverPose.thumbRaise);
      const armSide = driverPose.lookToward !== 0 ? Math.sign(driverPose.lookToward) : -1;
      const handX = armSide * (24 + raise * 9);
      const handY = -48 - raise * 25;

      ctx.save();
      ctx.strokeStyle = slot === 'P1' ? '#2563EB' : '#E11D48';
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(armSide * 10, -45);
      ctx.lineTo(handX, handY + 5);
      ctx.stroke();

      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(handX - 6.5, handY - 4, 13, 11, 3.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FDE047';
      ctx.beginPath();
      ctx.roundRect(handX - 2.6, handY - 14.5, 5.2, 11.5, 2.6);
      ctx.fill();
      ctx.stroke();

      if (raise > 0.72) {
        ctx.strokeStyle = '#FDE047';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(handX - 11, handY - 11);
        ctx.lineTo(handX - 7, handY - 8);
        ctx.moveTo(handX + 11, handY - 11);
        ctx.lineTo(handX + 7, handY - 8);
        ctx.moveTo(handX, handY - 21);
        ctx.lineTo(handX, handY - 17);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  if (isFrontFacing) {
    // Front face shown halfway through a 360-degree mid-air stunt spin
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.roundRect(-18, -28, 36, 10, 3);
    ctx.fill();

    // Bright dual headlights
    ctx.fillStyle = '#FEF9C3';
    ctx.beginPath();
    ctx.roundRect(-39, -33, 16, 8, 3);
    ctx.roundRect(23, -33, 16, 8, 3);
    ctx.fill();

    // Side mirrors
    ctx.fillStyle = darkColor;
    ctx.fillRect(-38, -45, 7, 5);
    ctx.fillRect(31, -45, 7, 5);
  } else {
    // Rear spoiler wing
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(-38, -48, 76, 5);
    ctx.fillRect(-26, -44, 5, 6);
    ctx.fillRect(21, -44, 5, 6);

    // Taillights (brighten when braking)
    ctx.fillStyle = car.isBraking ? '#FF4D4D' : '#DC2626';
    ctx.beginPath();
    ctx.roundRect(-38, -32, 16, 7, 2);
    ctx.roundRect(22, -32, 16, 7, 2);
    ctx.fill();
    if (car.isBraking) {
      ctx.fillStyle = 'rgba(255, 180, 180, 0.9)';
      ctx.fillRect(-35, -30, 10, 3);
      ctx.fillRect(25, -30, 10, 3);
    }

    // Exhaust pipes & flames
    ctx.fillStyle = '#475569';
    ctx.beginPath();
    ctx.arc(-22, -12, 4.5, 0, Math.PI * 2);
    ctx.arc(22, -12, 4.5, 0, Math.PI * 2);
    ctx.fill();

    if (car.isNitroActive || car.isBoostingPad || (jumpY > 8 && (driverPose?.celebrate ?? 0) > 0)) {
      const flameR = 8 + Math.sin(timeSec * 52) * 3;
      ctx.fillStyle = car.isBoostingPad ? '#10B981' : '#F59E0B';
      ctx.beginPath();
      ctx.arc(-22, -10, flameR, 0, Math.PI * 2);
      ctx.arc(22, -10, flameR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();

  if (scale > 0.14) {
    ctx.save();
    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    const tw = ctx.measureText(label).width;
    const poseExtra =
      driverPose && ((driverPose.celebrate ?? 0) > 0.3 || driverPose.thumbRaise > 0.4) ? 94 : 74;
    const tagY = sy - (poseExtra + jumpY) * scale - 10;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.beginPath();
    ctx.roundRect(sx - tw / 2 - 7, tagY - 12, tw + 14, 17, 6);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, sx, tagY);
    ctx.restore();
  }
}

function drawDriverCockpit(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  selfCar: RenderCar,
  oppCar: RenderCar | null,
  slot: PlayerSlot,
  timeSec: number,
  boostBurst: number,
): void {
  const hoodColor = slot === 'P1' ? '#2563EB' : '#E11D48';
  const hoodShade = slot === 'P1' ? '#1D4ED8' : '#BE123C';
  const hoodHighlight = slot === 'P1' ? '#60A5FA' : '#FB7185';
  const stripeColor = slot === 'P1' ? '#DBEAFE' : '#FFE4E6';
  const accentColor = slot === 'P1' ? '#3B82F6' : '#F43F5E';
  const gloveAccent = slot === 'P1' ? '#60A5FA' : '#FB7185';
  const oppSlot: PlayerSlot = slot === 'P1' ? 'P2' : 'P1';
  const steerAngle = selfCar.heading * 2.6;

  ctx.save();

  // Subtle hood edge glow when Speed Booster is active
  if (boostBurst > 0.02 || selfCar.isBoostingPad) {
    const glowAlpha = Math.min(0.3, (selfCar.isBoostingPad ? 0.22 : 0) + boostBurst * 0.24);
    const hoodGlow = ctx.createRadialGradient(
      width / 2,
      height * 0.85,
      40,
      width / 2,
      height * 0.85,
      width * 0.48,
    );
    hoodGlow.addColorStop(0, `rgba(34, 211, 238, ${glowAlpha})`);
    hoodGlow.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = hoodGlow;
    ctx.fillRect(0, height * 0.54, width, height * 0.46);
  }

  // 1. Sculpted Sports Car Hood seen through lower windshield
  const hoodTopY = height - Math.min(92, Math.max(66, height * 0.22));
  const hoodHalfTop = Math.min(200, width * 0.24);
  const hoodHalfBottom = Math.min(350, width * 0.42);

  const hoodGrad = ctx.createLinearGradient(0, hoodTopY - 8, 0, height);
  hoodGrad.addColorStop(0, hoodHighlight);
  hoodGrad.addColorStop(0.18, hoodColor);
  hoodGrad.addColorStop(1, hoodShade);

  ctx.fillStyle = hoodGrad;
  ctx.beginPath();
  ctx.moveTo(width / 2 - hoodHalfTop, hoodTopY + 12);
  ctx.quadraticCurveTo(width / 2, hoodTopY - 10, width / 2 + hoodHalfTop, hoodTopY + 12);
  ctx.lineTo(width / 2 + hoodHalfBottom, height + 8);
  ctx.lineTo(width / 2 - hoodHalfBottom, height + 8);
  ctx.closePath();
  ctx.fill();

  // Hood center racing stripe + twin matte vents
  ctx.fillStyle = stripeColor;
  ctx.beginPath();
  ctx.moveTo(width / 2 - 11, hoodTopY + 1);
  ctx.lineTo(width / 2 + 11, hoodTopY + 1);
  ctx.lineTo(width / 2 + 21, height + 8);
  ctx.lineTo(width / 2 - 21, height + 8);
  ctx.closePath();
  ctx.fill();

  // Aerodynamic power-bulge crease lines & hood vents
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1.4;
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(width / 2 + s * (hoodHalfTop * 0.48), hoodTopY + 8);
    ctx.lineTo(width / 2 + s * (hoodHalfBottom * 0.56), height);
    ctx.stroke();

    // Matte dark hood air intake louver
    ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
    ctx.beginPath();
    ctx.moveTo(width / 2 + s * 42, hoodTopY + 14);
    ctx.lineTo(width / 2 + s * 76, hoodTopY + 17);
    ctx.lineTo(width / 2 + s * 92, hoodTopY + 34);
    ctx.lineTo(width / 2 + s * 52, hoodTopY + 31);
    ctx.closePath();
    ctx.fill();
  }

  // 2. Windshield Frame: Top Sun-Visor Header + Angled A-Pillars
  ctx.fillStyle = 'rgba(2, 6, 23, 0.42)';
  ctx.fillRect(0, 0, width, 16);

  for (const side of [-1, 1]) {
    const edgeX = side < 0 ? 0 : width;
    const innerTopX = side < 0 ? 34 : width - 34;
    const innerBotX = side < 0 ? 12 : width - 12;

    ctx.fillStyle = '#0B1120';
    ctx.beginPath();
    ctx.moveTo(edgeX, 0);
    ctx.lineTo(innerTopX, 0);
    ctx.lineTo(innerBotX, height);
    ctx.lineTo(edgeX, height);
    ctx.closePath();
    ctx.fill();

    // Crisp inner A-pillar trim bevel
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(innerTopX, 0);
    ctx.lineTo(innerBotX, height);
    ctx.stroke();
  }

  // 3. Left & Right Aerodynamic Wing Mirrors (with live rival reflection dot when behind!)
  const mirrorY = height * 0.65;
  const mirrorW = Math.min(54, Math.max(40, width * 0.065));
  const mirrorH = Math.min(30, Math.max(22, height * 0.072));
  const oppBehind = oppCar ? selfCar.distance - oppCar.distance > 35 : false;
  const oppDeltaX = oppCar ? oppCar.x - selfCar.x : 0;

  for (const side of [-1, 1]) {
    const mx = side < 0 ? 16 : width - 16 - mirrorW;
    ctx.save();

    // Mirror stalk attaching to A-pillar
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(side < 0 ? 6 : width - 20, mirrorY + mirrorH * 0.42, 14, 6);

    // Outer painted mirror shell
    ctx.fillStyle = hoodShade;
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(mx, mirrorY, mirrorW, mirrorH, 8);
    ctx.fill();
    ctx.stroke();

    // Inner mirror glass
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.roundRect(mx + 4, mirrorY + 3.5, mirrorW - 8, mirrorH - 7, 5);
    ctx.fill();

    // Horizon reflection line inside mirror
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fillRect(mx + 5, mirrorY + 4, mirrorW - 10, (mirrorH - 8) * 0.45);

    // Live rival headlights dot in left/right mirror when rival is behind
    if (oppBehind && ((side < 0 && oppDeltaX <= 30) || (side > 0 && oppDeltaX >= -30))) {
      const distGap = selfCar.distance - (oppCar?.distance ?? 0);
      const proximity = Math.max(0.25, Math.min(1, 1 - distGap / 1400));
      const dotX = mx + mirrorW / 2 + Math.max(-10, Math.min(10, oppDeltaX * 0.06));
      const dotY = mirrorY + mirrorH * 0.62;
      ctx.fillStyle = oppSlot === 'P1' ? '#60A5FA' : '#FB7185';
      ctx.globalAlpha = 0.45 + 0.55 * proximity;
      ctx.beginPath();
      ctx.arc(dotX - 3.5, dotY, 2 + proximity * 1.3, 0, Math.PI * 2);
      ctx.arc(dotX + 3.5, dotY, 2 + proximity * 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  // 4. Layered Sports Dashboard Pad & Carbon Console
  const dashTopY = height - Math.min(68, Math.max(50, height * 0.165));
  const dashGrad = ctx.createLinearGradient(0, dashTopY - 10, 0, height);
  dashGrad.addColorStop(0, '#1E293B');
  dashGrad.addColorStop(0.24, '#0F172A');
  dashGrad.addColorStop(1, '#020617');

  ctx.fillStyle = dashGrad;
  ctx.beginPath();
  ctx.moveTo(0, dashTopY + 14);
  ctx.quadraticCurveTo(width / 2, dashTopY - 14, width, dashTopY + 14);
  ctx.lineTo(width, height + 12);
  ctx.lineTo(0, height + 12);
  ctx.closePath();
  ctx.fill();

  // Accent team-colored dashboard trim line
  ctx.strokeStyle = accentColor;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(14, dashTopY + 17);
  ctx.quadraticCurveTo(width / 2, dashTopY - 8, width - 14, dashTopY + 17);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Layout geometry for Steering Wheel, Hooded Speedometer Binnacle & Telemetry Screen
  const wheelR = Math.min(50, Math.max(36, height * 0.125));
  const wheelX = Math.min(width * 0.5, Math.max(width * 0.44, width - 325));
  const wheelY = height - wheelR * 0.46;

  const dialR = Math.min(32, Math.max(24, height * 0.078));
  const clusterCenterX = Math.max(dialR + 126, wheelX - wheelR - dialR - 22);
  const dialCenterY = height - dialR - 7;

  // Hooded Instrument Binnacle around the Speedometer & Shift-Light Strip
  ctx.fillStyle = '#090F1C';
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(clusterCenterX, dialCenterY, dialR + 9, Math.PI * 0.92, Math.PI * 2.08);
  ctx.lineTo(clusterCenterX + dialR + 9, height);
  ctx.lineTo(clusterCenterX - dialR - 9, height);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Sequential RPM Shift-Light LEDs along top of binnacle (6 LEDs)
  const kmh = Math.round(selfCar.speed * 0.36);
  const maxGaugeKmh = 350;
  const speedRatio = Math.min(1, Math.max(0, kmh / maxGaugeKmh));
  const activeLeds = Math.round(speedRatio * 6);
  const redlineFlash = activeLeds >= 6 && Math.floor(timeSec * 10) % 2 === 0;

  for (let l = 0; l < 6; l += 1) {
    const lx = clusterCenterX - 22 + l * 8.8;
    const ly = dialCenterY - dialR - 3;
    const lit = l < activeLeds && (!redlineFlash || l < 4);
    ctx.fillStyle = !lit
      ? 'rgba(51, 65, 85, 0.7)'
      : l < 2
        ? '#38BDF8'
        : l < 4
          ? '#10B981'
          : '#F59E0B';
    ctx.beginPath();
    ctx.arc(lx, ly, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Speedometer Track Arc
  const arcStart = Math.PI * 0.78;
  const arcSpan = Math.PI * 1.44;
  const arcEnd = arcStart + arcSpan;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(clusterCenterX, dialCenterY, dialR - 3, arcStart, arcEnd);
  ctx.stroke();

  // Active Speed Sweep Arc
  if (speedRatio > 0.01) {
    const activeEnd = arcStart + arcSpan * speedRatio;
    ctx.strokeStyle =
      selfCar.isNitroActive || selfCar.isBoostingPad
        ? '#F59E0B'
        : speedRatio > 0.78
          ? '#10B981'
          : '#38BDF8';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(clusterCenterX, dialCenterY, dialR - 3, arcStart, activeEnd);
    ctx.stroke();
  }

  // Speedometer Needle
  const needleAngle = arcStart + arcSpan * speedRatio;
  ctx.strokeStyle = '#F43F5E';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(clusterCenterX, dialCenterY);
  ctx.lineTo(
    clusterCenterX + Math.cos(needleAngle) * (dialR - 6),
    dialCenterY + Math.sin(needleAngle) * (dialR - 6),
  );
  ctx.stroke();

  // Digital Speed + Gear Readout
  const gearLabel =
    selfCar.stopTimer > 0
      ? 'P'
      : kmh <= 2
        ? 'N'
        : String(Math.min(6, Math.max(1, Math.ceil(kmh / 52))));

  ctx.fillStyle = '#F8FAFC';
  ctx.font = `700 ${Math.max(11, Math.round(dialR * 0.42))}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.fillText(String(kmh), clusterCenterX, dialCenterY + 3);

  ctx.fillStyle =
    selfCar.isNitroActive || selfCar.isBoostingPad
      ? '#FBBF24'
      : selfCar.isBraking
        ? '#FB7185'
        : '#38BDF8';
  ctx.font = `700 ${Math.max(9, Math.round(dialR * 0.3))}px "JetBrains Mono", monospace`;
  ctx.fillText(`G${gearLabel}`, clusterCenterX, dialCenterY + dialR * 0.48);

  // Digital Telemetry Screen Pod cleanly to the left of the Speedometer Binnacle
  const podW = Math.min(126, Math.max(94, clusterCenterX - dialR - 26));
  const podH = dialR * 1.72;
  const podX = Math.max(16, clusterCenterX - dialR - podW - 16);
  const podY = dialCenterY - podH / 2;

  if (podW >= 88) {
    ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.75)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(podX, podY, podW, podH, 8);
    ctx.fill();
    ctx.stroke();

    const nitroPct = Math.round(Math.max(0, Math.min(100, selfCar.nitro)));
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText('NITRO', podX + 7, podY + 12);
    ctx.textAlign = 'right';
    ctx.fillStyle = selfCar.isNitroActive
      ? '#FBBF24'
      : nitroPct >= 100
        ? '#34D399'
        : '#38BDF8';
    ctx.fillText(
      selfCar.isNitroActive ? 'FIRING' : nitroPct >= 100 ? 'READY' : `${nitroPct}%`,
      podX + podW - 7,
      podY + 12,
    );

    const barX = podX + 7;
    const barY = podY + 16;
    const barW = podW - 14;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, 5.5, 3);
    ctx.fill();

    if (nitroPct > 0) {
      ctx.fillStyle = selfCar.isNitroActive
        ? '#F59E0B'
        : nitroPct >= 100
          ? '#10B981'
          : '#38BDF8';
      ctx.beginPath();
      ctx.roundRect(barX, barY, (barW * nitroPct) / 100, 5.5, 3);
      ctx.fill();
    }

    const lights: Array<{ label: string; active: boolean; bg: string; fg: string }> = [
      { label: 'BRK', active: selfCar.isBraking, bg: '#DC2626', fg: '#FFFFFF' },
      { label: 'EDGE', active: selfCar.isOffRoad, bg: '#EA580C', fg: '#FFFFFF' },
      { label: 'DRFT', active: selfCar.isDrafting, bg: '#0284C7', fg: '#FFFFFF' },
      {
        label: selfCar.stopTimer > 0 ? 'STOP' : 'BST',
        active: selfCar.stopTimer > 0 || selfCar.isNitroActive || selfCar.isBoostingPad,
        bg: selfCar.stopTimer > 0 ? '#E11D48' : '#10B981',
        fg: '#FFFFFF',
      },
    ];

    const ledGap = 3.5;
    const ledW = (barW - ledGap * (lights.length - 1)) / lights.length;
    const ledY = podY + 26;
    const ledH = Math.max(13, podH - 32);

    lights.forEach((led, idx) => {
      const lx = barX + idx * (ledW + ledGap);
      ctx.fillStyle = led.active ? led.bg : 'rgba(30, 41, 59, 0.85)';
      ctx.beginPath();
      ctx.roundRect(lx, ledY, ledW, ledH, 3);
      ctx.fill();

      ctx.fillStyle = led.active ? led.fg : '#64748B';
      ctx.font = '700 7px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(led.label, lx + ledW / 2, ledY + ledH * 0.68);
    });
  }

  // 5. GT Sports Steering Wheel + Paddle Shifters + Driver Gloved Hands
  ctx.save();
  ctx.translate(wheelX, wheelY);
  ctx.rotate(steerAngle);

  // Metal Paddle Shifters behind wheel
  ctx.fillStyle = '#475569';
  ctx.beginPath();
  ctx.roundRect(-wheelR * 0.72, -16, 12, 24, 3);
  ctx.roundRect(wheelR * 0.72 - 12, -16, 12, 24, 3);
  ctx.fill();

  // Steering wheel outer rim shadow & carbon ring
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(10, wheelR * 0.26);
  ctx.beginPath();
  ctx.arc(0, 0, wheelR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#1E293B';
  ctx.lineWidth = Math.max(7.5, wheelR * 0.2);
  ctx.beginPath();
  ctx.arc(0, 0, wheelR, 0, Math.PI * 2);
  ctx.stroke();

  // Top-center alignment stripe
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = Math.max(7.5, wheelR * 0.2);
  ctx.beginPath();
  ctx.arc(0, 0, wheelR, -Math.PI / 2 - 0.14, -Math.PI / 2 + 0.14);
  ctx.stroke();

  // Horizontal & lower spokes
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = Math.max(7, wheelR * 0.17);
  ctx.beginPath();
  ctx.moveTo(-wheelR + 4, 2);
  ctx.lineTo(wheelR - 4, 2);
  ctx.moveTo(0, 2);
  ctx.lineTo(0, wheelR - 4);
  ctx.stroke();

  // Center carbon hub + team emblem dot
  ctx.fillStyle = '#090F1C';
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, wheelR * 0.29, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.arc(0, 0, wheelR * 0.1, 0, Math.PI * 2);
  ctx.fill();

  // Gloved Racing Hands gripping 9-and-3 on the wheel
  for (const handSide of [-1, 1]) {
    ctx.save();
    ctx.translate(handSide * wheelR * 0.96, 2);

    // Racing suit cuff extending down-outward
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.roundRect(handSide > 0 ? -4 : -14, 4, 18, 28, 6);
    ctx.fill();

    // Padded racing glove wrapping the wheel rim
    ctx.fillStyle = '#F8FAFC';
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(-8, -11, 16, 22, 6);
    ctx.fill();
    ctx.stroke();

    // Colored glove knuckle stripe
    ctx.fillStyle = gloveAccent;
    ctx.fillRect(-5, -4, 10, 4);

    ctx.restore();
  }

  ctx.restore();
  ctx.restore();
}

function drawHoodCamOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  selfCar: RenderCar,
  slot: PlayerSlot,
  boostBurst: number,
): void {
  const hoodColor = slot === 'P1' ? '#2563EB' : '#E11D48';
  const hoodShade = slot === 'P1' ? '#1D4ED8' : '#BE123C';
  const hoodHighlight = slot === 'P1' ? '#60A5FA' : '#FB7185';
  const stripeColor = slot === 'P1' ? '#DBEAFE' : '#FFE4E6';

  ctx.save();

  if (boostBurst > 0.02 || selfCar.isBoostingPad) {
    const glowAlpha = Math.min(0.28, (selfCar.isBoostingPad ? 0.2 : 0) + boostBurst * 0.22);
    const hoodGlow = ctx.createRadialGradient(width / 2, height * 0.92, 30, width / 2, height * 0.92, width * 0.42);
    hoodGlow.addColorStop(0, `rgba(34, 211, 238, ${glowAlpha})`);
    hoodGlow.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = hoodGlow;
    ctx.fillRect(0, height * 0.65, width, height * 0.35);
  }

  const hoodTopY = height - Math.min(54, Math.max(40, height * 0.125));
  const hoodHalfTop = Math.min(180, width * 0.21);
  const hoodHalfBottom = Math.min(285, width * 0.34);

  const hoodGrad = ctx.createLinearGradient(0, hoodTopY - 6, 0, height);
  hoodGrad.addColorStop(0, hoodHighlight);
  hoodGrad.addColorStop(0.25, hoodColor);
  hoodGrad.addColorStop(1, hoodShade);

  ctx.fillStyle = hoodGrad;
  ctx.beginPath();
  ctx.moveTo(width / 2 - hoodHalfTop, hoodTopY + 8);
  ctx.quadraticCurveTo(width / 2, hoodTopY - 6, width / 2 + hoodHalfTop, hoodTopY + 8);
  ctx.lineTo(width / 2 + hoodHalfBottom, height + 4);
  ctx.lineTo(width / 2 - hoodHalfBottom, height + 4);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = stripeColor;
  ctx.beginPath();
  ctx.moveTo(width / 2 - 10, hoodTopY + 1);
  ctx.lineTo(width / 2 + 10, hoodTopY + 1);
  ctx.lineTo(width / 2 + 16, height + 4);
  ctx.lineTo(width / 2 - 16, height + 4);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(width / 2 - hoodHalfTop, hoodTopY + 8);
  ctx.quadraticCurveTo(width / 2, hoodTopY - 6, width / 2 + hoodHalfTop, hoodTopY + 8);
  ctx.stroke();

  ctx.restore();
}

function drawCompactSpeedCluster(
  ctx: CanvasRenderingContext2D,
  height: number,
  selfCar: RenderCar,
): void {
  const kmh = Math.round(selfCar.speed * 0.36);
  const nitroPct = Math.round(Math.max(0, Math.min(100, selfCar.nitro)));
  const gearLabel =
    selfCar.stopTimer > 0
      ? 'P'
      : kmh <= 2
        ? 'N'
        : String(Math.min(6, Math.max(1, Math.ceil(kmh / 52))));

  const boxX = 14;
  const boxW = 146;
  const boxH = 56;
  const boxY = height - boxH - 14;

  ctx.save();
  ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(String(kmh), boxX + 12, boxY + 27);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillText('km/h', boxX + 56, boxY + 26);

  ctx.fillStyle =
    selfCar.isNitroActive || selfCar.isBoostingPad
      ? '#FBBF24'
      : selfCar.isBraking
        ? '#FB7185'
        : '#38BDF8';
  ctx.font = '700 12px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`G${gearLabel}`, boxX + boxW - 12, boxY + 26);

  // Nitro bar
  ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.beginPath();
  ctx.roundRect(boxX + 12, boxY + 38, boxW - 24, 6, 3);
  ctx.fill();

  if (nitroPct > 0) {
    ctx.fillStyle = selfCar.isNitroActive
      ? '#F59E0B'
      : nitroPct >= 100
        ? '#10B981'
        : '#38BDF8';
    ctx.beginPath();
    ctx.roundRect(boxX + 12, boxY + 38, ((boxW - 24) * nitroPct) / 100, 6, 3);
    ctx.fill();
  }

  ctx.restore();
}

function drawSkyMiniView(
  ctx: CanvasRenderingContext2D,
  track: TrackConfig,
  selfRender: RenderCar | null,
  oppRender: RenderCar | null,
  selfSlot: PlayerSlot,
  oppSlot: PlayerSlot,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): void {
  const camDist = selfRender ? selfRender.distance : 0;
  const roadCenterCam = getRoadCenterOffset(track, camDist);
  const camX = selfRender ? roadCenterCam * 0.7 + selfRender.x * 0.3 : 0;
  const miniScale = 0.16;
  const anchorY = boxY + boxH * 0.72;
  const toMiniY = (d: number) => anchorY - (d - camDist) * miniScale;
  const toMiniX = (x: number) => boxX + boxW / 2 + (x - camX) * miniScale;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 12);
  ctx.save();
  ctx.clip();

  ctx.fillStyle = track.theme.turf;
  ctx.fillRect(boxX, boxY, boxW, boxH);

  const minDist = camDist - 260;
  const maxDist = camDist + 720;
  const samples: { cx: number; sy: number }[] = [];
  for (let d = minDist; d <= maxDist; d += 40) {
    samples.push({
      cx: toMiniX(getRoadCenterOffset(track, Math.max(0, d))),
      sy: toMiniY(d),
    });
  }

  const halfW = track.roadHalfWidth * miniScale;
  if (samples.length > 1) {
    // Coastal sandy beach + blue ocean strip on right side in Sky View
    if (track.id === 'coastal') {
      ctx.fillStyle = '#FDE68A';
      ctx.beginPath();
      ctx.moveTo(samples[0].cx + halfW + 2, samples[0].sy);
      for (let i = 1; i < samples.length; i += 1) {
        ctx.lineTo(samples[i].cx + halfW + 2, samples[i].sy);
      }
      ctx.lineTo(boxX + boxW + 20, boxY);
      ctx.lineTo(boxX + boxW + 20, boxY + boxH + 20);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#0EA5E9';
      ctx.beginPath();
      ctx.moveTo(samples[0].cx + halfW + 10, samples[0].sy);
      for (let i = 1; i < samples.length; i += 1) {
        ctx.lineTo(samples[i].cx + halfW + 10, samples[i].sy);
      }
      ctx.lineTo(boxX + boxW + 20, boxY);
      ctx.lineTo(boxX + boxW + 20, boxY + boxH + 20);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = track.theme.asphalt;
    ctx.beginPath();
    ctx.moveTo(samples[0].cx - halfW, samples[0].sy);
    for (let i = 1; i < samples.length; i += 1) {
      ctx.lineTo(samples[i].cx - halfW, samples[i].sy);
    }
    for (let i = samples.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(samples[i].cx + halfW, samples[i].sy);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(samples[0].cx - halfW + 1, samples[0].sy);
    for (let i = 1; i < samples.length; i += 1) {
      ctx.lineTo(samples[i].cx - halfW + 1, samples[i].sy);
    }
    ctx.moveTo(samples[0].cx + halfW - 1, samples[0].sy);
    for (let i = 1; i < samples.length; i += 1) {
      ctx.lineTo(samples[i].cx + halfW - 1, samples[i].sy);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(samples[0].cx, samples[0].sy);
    for (let i = 1; i < samples.length; i += 1) {
      ctx.lineTo(samples[i].cx, samples[i].sy);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = '#10B981';
  for (const pad of track.boostPads) {
    if (pad.distance < minDist || pad.distance > maxDist) continue;
    const px = toMiniX(getRoadCenterOffset(track, pad.distance) + pad.laneOffset * track.roadHalfWidth);
    const py = toMiniY(pad.distance);
    ctx.fillRect(px - 4, py - 4, 8, 8);
  }

  ctx.fillStyle = '#F59E0B';
  for (const obs of track.obstacles) {
    if (obs.distance < minDist || obs.distance > maxDist) continue;
    const ox = toMiniX(getRoadCenterOffset(track, obs.distance) + obs.laneOffset * track.roadHalfWidth);
    const oy = toMiniY(obs.distance);
    ctx.fillRect(ox - 4, oy - 2, 8, 4);
  }

  const drawMiniCar = (car: RenderCar | null, slot: PlayerSlot) => {
    if (!car) return;
    const cx = toMiniX(car.x);
    const cy = toMiniY(car.distance);
    if (cy < boxY - 12 || cy > boxY + boxH + 12) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(car.heading);
    ctx.fillStyle = slot === 'P1' ? '#2563EB' : '#E11D48';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(-4.5, -7.5, 9, 15, 2.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  drawMiniCar(oppRender, oppSlot);
  drawMiniCar(selfRender, selfSlot);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fillRect(boxX, boxY, boxW, 18);
  ctx.font = '700 9px "JetBrains Mono", monospace';
  ctx.fillStyle = '#E2E8F0';
  ctx.textAlign = 'left';
  ctx.fillText('SKY VIEW', boxX + 8, boxY + 12);

  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 12);
  ctx.stroke();
  ctx.restore();
}

function drawFlatCloud(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(cx - 34 * scale, cy - 7 * scale, 68 * scale, 16 * scale, 8 * scale);
  ctx.arc(cx - 12 * scale, cy - 6 * scale, 14 * scale, 0, Math.PI * 2);
  ctx.arc(cx + 10 * scale, cy - 9 * scale, 17 * scale, 0, Math.PI * 2);
  ctx.fill();
}

function renderStaticBackdropToCanvas(
  trackId: TrackConfig['id'],
  cacheW: number,
  horizonY: number,
  dpr: number,
): HTMLCanvasElement {
  const offscreen = document.createElement('canvas');
  offscreen.width = Math.max(1, Math.ceil(cacheW * dpr));
  offscreen.height = Math.max(1, Math.ceil((horizonY + 2) * dpr));
  const bctx = offscreen.getContext('2d');
  if (!bctx) return offscreen;

  bctx.save();
  bctx.scale(dpr, dpr);

  const viewCenterX = cacheW * 0.5;
  const viewW = cacheW - BACKDROP_PARALLAX_PAD * 2;

  if (trackId === 'coastal') {
    // 1. Simple flat two-band blue sky
    bctx.fillStyle = '#38BDF8';
    bctx.fillRect(0, 0, cacheW, horizonY * 0.6);
    bctx.fillStyle = '#7DD3FC';
    bctx.fillRect(0, horizonY * 0.6, cacheW, horizonY * 0.4 + 2);

    // 2. Bright yellow circular sun (flat geometric style)
    const sunX = viewCenterX - viewW * 0.16;
    const sunY = horizonY * 0.3;
    bctx.fillStyle = 'rgba(254, 240, 138, 0.38)';
    bctx.beginPath();
    bctx.arc(sunX, sunY, 27, 0, Math.PI * 2);
    bctx.fill();
    bctx.fillStyle = '#FACC15';
    bctx.beginPath();
    bctx.arc(sunX, sunY, 19, 0, Math.PI * 2);
    bctx.fill();

    // 3. Static flat white clouds
    drawFlatCloud(bctx, viewCenterX - viewW * 0.36, horizonY * 0.24, 0.9);
    drawFlatCloud(bctx, viewCenterX + viewW * 0.04, horizonY * 0.2, 0.78);
    drawFlatCloud(bctx, viewCenterX + viewW * 0.32, horizonY * 0.3, 0.85);

    // 4. Blue ocean along the right horizon
    const oceanStartX = viewCenterX + viewW * 0.02;
    bctx.fillStyle = '#0EA5E9';
    bctx.fillRect(oceanStartX, horizonY - 22, cacheW - oceanStartX, 24);
    bctx.fillStyle = '#0284C7';
    bctx.fillRect(oceanStartX, horizonY - 22, cacheW - oceanStartX, 6);

    // Simple tiny sailboat silhouettes on the ocean
    for (const offset of [0.22, 0.37]) {
      const bx = viewCenterX + viewW * offset;
      const by = horizonY - 12;
      bctx.fillStyle = '#FFFFFF';
      bctx.beginPath();
      bctx.moveTo(bx, by - 12);
      bctx.lineTo(bx + 7, by - 2);
      bctx.lineTo(bx - 4, by - 2);
      bctx.closePath();
      bctx.fill();
      bctx.fillStyle = '#1E293B';
      bctx.fillRect(bx - 5, by - 2, 12, 2.5);
    }

    // 5. Basic low-poly green hills in far background (left & center)
    bctx.fillStyle = '#16A34A';
    bctx.beginPath();
    bctx.moveTo(0, horizonY);
    bctx.lineTo(cacheW * 0.14, horizonY - 40);
    bctx.lineTo(cacheW * 0.28, horizonY - 18);
    bctx.lineTo(cacheW * 0.42, horizonY - 46);
    bctx.lineTo(cacheW * 0.57, horizonY);
    bctx.closePath();
    bctx.fill();

    bctx.fillStyle = '#22C55E';
    bctx.beginPath();
    bctx.moveTo(0, horizonY);
    bctx.lineTo(cacheW * 0.09, horizonY - 24);
    bctx.lineTo(cacheW * 0.22, horizonY - 34);
    bctx.lineTo(cacheW * 0.35, horizonY - 14);
    bctx.lineTo(cacheW * 0.48, horizonY - 26);
    bctx.lineTo(cacheW * 0.62, horizonY);
    bctx.closePath();
    bctx.fill();

    // Thin sandy beach shore strip on right horizon edge
    bctx.fillStyle = '#FDE68A';
    bctx.fillRect(oceanStartX, horizonY - 3, cacheW - oceanStartX, 5);
  } else if (trackId === 'canyon') {
    // 1. Warm light-blue flat sky bands
    bctx.fillStyle = '#60A5FA';
    bctx.fillRect(0, 0, cacheW, horizonY * 0.45);
    bctx.fillStyle = '#BAE6FD';
    bctx.fillRect(0, horizonY * 0.45, cacheW, horizonY * 0.4);
    bctx.fillStyle = '#FEF3C7';
    bctx.fillRect(0, horizonY * 0.85, cacheW, horizonY * 0.15 + 2);

    // 2. Static flat white clouds
    drawFlatCloud(bctx, viewCenterX - viewW * 0.34, horizonY * 0.24, 0.85);
    drawFlatCloud(bctx, viewCenterX - viewW * 0.02, horizonY * 0.18, 0.72);
    drawFlatCloud(bctx, viewCenterX + viewW * 0.28, horizonY * 0.28, 0.9);

    // 3. Distant layered mountain silhouettes
    bctx.fillStyle = '#FDBA74';
    bctx.beginPath();
    bctx.moveTo(0, horizonY);
    const farStep = 70;
    for (let x = 0, idx = 0; x <= cacheW + farStep; x += farStep, idx += 1) {
      const h = 16 + ((idx * 17) % 24);
      bctx.lineTo(x, horizonY - h);
    }
    bctx.lineTo(cacheW, horizonY);
    bctx.closePath();
    bctx.fill();

    // 4. Large orange & brown flat-shaded canyon mountains / mesas
    const mesaSpacing = 175;
    for (let mx = 40, idx = 0; mx < cacheW + mesaSpacing; mx += mesaSpacing, idx += 1) {
      const mw = 86 + (idx % 3) * 26;
      const mh = 34 + (idx % 4) * 11;

      // Dark brown-orange shadow slope
      bctx.fillStyle = '#9A3412';
      bctx.beginPath();
      bctx.moveTo(mx - mw * 0.62, horizonY);
      bctx.lineTo(mx - mw * 0.34, horizonY - mh);
      bctx.lineTo(mx + mw * 0.32, horizonY - mh);
      bctx.lineTo(mx + mw * 0.6, horizonY);
      bctx.closePath();
      bctx.fill();

      // Sunlit orange right facet
      bctx.fillStyle = '#EA580C';
      bctx.beginPath();
      bctx.moveTo(mx - mw * 0.04, horizonY);
      bctx.lineTo(mx - mw * 0.06, horizonY - mh);
      bctx.lineTo(mx + mw * 0.32, horizonY - mh);
      bctx.lineTo(mx + mw * 0.6, horizonY);
      bctx.closePath();
      bctx.fill();

      // Light-orange top rim
      bctx.fillStyle = '#FB923C';
      bctx.fillRect(mx - mw * 0.34, horizonY - mh, mw * 0.66, 3.5);
    }

    // Low foreground sandy-brown ridge
    bctx.fillStyle = '#C2410C';
    bctx.beginPath();
    bctx.moveTo(0, horizonY);
    for (let x = 0, idx = 0; x <= cacheW + 55; x += 55, idx += 1) {
      const h = 6 + ((idx * 11) % 12);
      bctx.lineTo(x, horizonY - h);
    }
    bctx.lineTo(cacheW, horizonY);
    bctx.closePath();
    bctx.fill();
  } else {
    // Grand Speedway: Night-time city racing highway
    // 1. Flat dark navy-blue night sky
    bctx.fillStyle = '#09112E';
    bctx.fillRect(0, 0, cacheW, horizonY * 0.58);
    bctx.fillStyle = '#111E4A';
    bctx.fillRect(0, horizonY * 0.58, cacheW, horizonY * 0.42 + 2);

    // 2. Small static stars
    bctx.fillStyle = '#FFFFFF';
    for (let s = 0; s < 36; s += 1) {
      const sx = ((s * 97 + 23) % cacheW);
      const sy = 8 + ((s * 43) % Math.max(20, horizonY * 0.55));
      const size = s % 3 === 0 ? 2 : 1.3;
      bctx.fillRect(sx, sy, size, size);
    }

    // 3. Simple white moon (clean flat 2D disc)
    const moonX = viewCenterX + viewW * 0.28;
    const moonY = horizonY * 0.28;
    bctx.fillStyle = 'rgba(147, 197, 253, 0.2)';
    bctx.beginPath();
    bctx.arc(moonX, moonY, 21, 0, Math.PI * 2);
    bctx.fill();
    bctx.fillStyle = '#F8FAFC';
    bctx.beginPath();
    bctx.arc(moonX, moonY, 14.5, 0, Math.PI * 2);
    bctx.fill();

    // 4. Basic city buildings in different heights with small yellow & blue rectangular windows
    const bStep = 34;
    for (let bx = 0, idx = 0; bx < cacheW; bx += bStep, idx += 1) {
      if (idx % 6 === 2) continue;
      const bw = 20 + (idx % 3) * 8;
      const bh = 24 + (idx % 5) * 11;
      bctx.fillStyle = idx % 2 === 0 ? '#0F172A' : '#1E293B';
      bctx.fillRect(bx, horizonY - bh, bw, bh);

      // Small yellow & blue rectangular windows
      for (let wy = horizonY - bh + 5; wy < horizonY - 12; wy += 7) {
        bctx.fillStyle = (idx + wy) % 2 === 0 ? '#FACC15' : '#38BDF8';
        bctx.fillRect(bx + 4, wy, 3.5, 3.5);
        if (bw > 22) {
          bctx.fillStyle = (idx + wy) % 3 === 0 ? '#38BDF8' : '#FACC15';
          bctx.fillRect(bx + 12, wy, 3.5, 3.5);
        }
      }
    }

    // 5. Dark green grass & simple bushes along the skyline base
    bctx.fillStyle = '#14532D';
    bctx.fillRect(0, horizonY - 9, cacheW, 11);
    bctx.fillStyle = '#166534';
    for (let gx = 10, idx = 0; gx < cacheW; gx += 26, idx += 1) {
      const r = 7 + (idx % 3) * 3;
      bctx.beginPath();
      bctx.arc(gx, horizonY - 4, r, Math.PI, 0);
      bctx.fill();
    }
  }

  bctx.restore();
  return offscreen;
}

export function drawMapBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  horizonY: number,
  track: TrackConfig,
  roadCenterAtSelf: number,
  _timeSec: number,
): void {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(horizonY));
  const transform = ctx.getTransform();
  const dpr = Math.max(1, Math.min(2, Math.round((Math.abs(transform.a) || 1) * 100) / 100));
  const cacheKey = `${track.id}:${safeW}:${safeH}:${dpr}`;

  let entry = BACKDROP_CACHE.get(cacheKey);
  if (!entry) {
    if (BACKDROP_CACHE.size >= 8) {
      const oldestKey = BACKDROP_CACHE.keys().next().value;
      if (oldestKey !== undefined) BACKDROP_CACHE.delete(oldestKey);
    }
    const cacheW = safeW + BACKDROP_PARALLAX_PAD * 2;
    entry = {
      canvas: renderStaticBackdropToCanvas(track.id, cacheW, safeH, dpr),
      trackId: track.id,
      width: safeW,
      horizonY: safeH,
      dpr,
    };
    BACKDROP_CACHE.set(cacheKey, entry);
  }

  const shiftX = Math.max(
    -BACKDROP_PARALLAX_PAD,
    Math.min(BACKDROP_PARALLAX_PAD, -roadCenterAtSelf * 0.14),
  );
  const srcW = Math.min(entry.canvas.width, Math.round(safeW * dpr));
  const srcH = Math.min(entry.canvas.height, Math.round((safeH + 1) * dpr));
  const rawSrcX = Math.round((BACKDROP_PARALLAX_PAD - shiftX) * dpr);
  const srcX = Math.max(0, Math.min(entry.canvas.width - srcW, rawSrcX));

  ctx.drawImage(entry.canvas, srcX, 0, srcW, srcH, 0, 0, width, horizonY + 1);
}

export function drawRoadsideProp(
  ctx: CanvasRenderingContext2D,
  trackId: TrackConfig['id'],
  side: number,
  sx: number,
  sy: number,
  s: number,
  propIdx: number,
): void {
  if (s < 0.04) return;
  ctx.save();
  ctx.translate(sx, sy);
  ctx.scale(s, s);

  if (trackId === 'canyon') {
    if (propIdx % 3 === 0) {
      // Small cartoon low-poly rock + tiny desert bush
      ctx.fillStyle = '#9A3412';
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.lineTo(-14, -30);
      ctx.lineTo(4, -36);
      ctx.lineTo(22, -16);
      ctx.lineTo(24, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#EA580C';
      ctx.beginPath();
      ctx.moveTo(-14, -30);
      ctx.lineTo(4, -36);
      ctx.lineTo(6, 0);
      ctx.lineTo(-10, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#84CC16';
      ctx.beginPath();
      ctx.arc(-16, -2, 8, Math.PI, 0);
      ctx.arc(-7, -3, 6, Math.PI, 0);
      ctx.fill();
    } else if (propIdx % 3 === 1) {
      // Basic green saguaro cactus
      ctx.fillStyle = '#15803D';
      ctx.beginPath();
      ctx.roundRect(-6, -66, 12, 66, 6);
      ctx.roundRect(-20, -44, 15, 8, 4);
      ctx.roundRect(-20, -56, 8, 20, 4);
      ctx.roundRect(5, -34, 15, 8, 4);
      ctx.roundRect(12, -48, 8, 22, 4);
      ctx.fill();

      ctx.fillStyle = '#22C55E';
      ctx.fillRect(-2, -62, 3, 58);
    } else {
      // Smaller twin cactus + tiny desert bush
      ctx.fillStyle = '#16A34A';
      ctx.beginPath();
      ctx.roundRect(-5, -46, 10, 46, 5);
      ctx.roundRect(4, -30, 12, 7, 3.5);
      ctx.roundRect(10, -40, 7, 16, 3.5);
      ctx.fill();

      ctx.fillStyle = '#65A30D';
      ctx.beginPath();
      ctx.arc(-14, 0, 9, Math.PI, 0);
      ctx.arc(-5, 0, 7, Math.PI, 0);
      ctx.fill();
    }
  } else if (trackId === 'speedway') {
    if (propIdx % 2 === 0) {
      // Simple streetlight with small flat light glow (no gradients)
      const dir = side > 0 ? -1 : 1;
      ctx.fillStyle = '#64748B';
      ctx.fillRect(-2.5, -88, 5, 88);
      ctx.fillRect(dir > 0 ? 0 : -22, -90, 22, 4.5);

      // Lamp housing + bright bulb
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(dir > 0 ? 12 : -26, -92, 14, 6);
      ctx.fillStyle = '#E0F2FE';
      ctx.fillRect(dir > 0 ? 14 : -24, -87, 10, 3);

      // Small flat translucent cyan light glow triangle
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.beginPath();
      ctx.moveTo(dir * 14, -84);
      ctx.lineTo(dir * 24, -84);
      ctx.lineTo(dir * 52, 0);
      ctx.lineTo(dir * -4, 0);
      ctx.closePath();
      ctx.fill();
    } else {
      // Basic dark-green geometric tree & bush
      ctx.fillStyle = '#78350F';
      ctx.fillRect(-4, -20, 8, 20);

      ctx.fillStyle = '#14532D';
      ctx.beginPath();
      ctx.moveTo(-22, -18);
      ctx.lineTo(0, -56);
      ctx.lineTo(22, -18);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#166534';
      ctx.beginPath();
      ctx.moveTo(-17, -34);
      ctx.lineTo(0, -68);
      ctx.lineTo(17, -34);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#15803D';
      ctx.beginPath();
      ctx.arc(16, 0, 10, Math.PI, 0);
      ctx.fill();
    }
  } else {
    // Coastal Sprint: Low-poly palm trees, small bushes & rocks
    if (propIdx % 4 === 1) {
      // Simple faceted grey rock + green bush
      ctx.fillStyle = '#64748B';
      ctx.beginPath();
      ctx.moveTo(-20, 0);
      ctx.lineTo(-12, -24);
      ctx.lineTo(6, -26);
      ctx.lineTo(20, -10);
      ctx.lineTo(22, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(-12, -24);
      ctx.lineTo(6, -26);
      ctx.lineTo(4, -6);
      ctx.lineTo(-10, -6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#16A34A';
      ctx.beginPath();
      ctx.arc(14, 0, 11, Math.PI, 0);
      ctx.arc(24, 0, 8, Math.PI, 0);
      ctx.fill();
    } else if (propIdx % 4 === 3) {
      // Small bright coastal bush cluster
      ctx.fillStyle = '#16A34A';
      ctx.beginPath();
      ctx.arc(-10, 0, 13, Math.PI, 0);
      ctx.arc(8, 0, 15, Math.PI, 0);
      ctx.fill();
      ctx.fillStyle = '#22C55E';
      ctx.beginPath();
      ctx.arc(0, -4, 11, Math.PI, 0);
      ctx.fill();
    } else {
      // Low-poly palm tree with geometric leaves
      const lean = side > 0 ? -8 : 8;
      ctx.fillStyle = '#92400E';
      ctx.beginPath();
      ctx.moveTo(-5, 0);
      ctx.lineTo(lean - 3, -78);
      ctx.lineTo(lean + 3, -78);
      ctx.lineTo(5, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#B45309';
      ctx.beginPath();
      ctx.moveTo(-1, 0);
      ctx.lineTo(lean, -78);
      ctx.lineTo(lean + 3, -78);
      ctx.lineTo(5, 0);
      ctx.closePath();
      ctx.fill();

      const topX = lean;
      const topY = -78;
      const frondAngles = [-2.6, -1.9, -0.95, -0.35, 0.35, 2.8];
      for (let f = 0; f < frondAngles.length; f += 1) {
        const ang = frondAngles[f];
        ctx.save();
        ctx.translate(topX, topY);
        ctx.rotate(ang);
        ctx.fillStyle = f % 2 === 0 ? '#16A34A' : '#22C55E';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(15, -7);
        ctx.lineTo(34, 2);
        ctx.lineTo(14, 4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  ctx.restore();
}

export function drawSpeedBoostPad(
  ctx: CanvasRenderingContext2D,
  cxNear: number,
  syNear: number,
  halfWNear: number,
  cxFar: number,
  syFar: number,
  halfWFar: number,
  scale: number,
  timeSec: number,
): void {
  const quadHeight = syNear - syFar;
  if (quadHeight < 1.5 || halfWNear < 2) return;

  const pt = (u: number, v: number): [number, number] => {
    const cx = cxNear + (cxFar - cxNear) * v;
    const sy = syNear + (syFar - syNear) * v;
    const hw = halfWNear + (halfWFar - halfWNear) * v;
    return [cx + u * hw, sy];
  };

  const traceQuad = (uLeft: number, uRight: number, v0: number, v1: number) => {
    const [x0, y0] = pt(uLeft, v0);
    const [x1, y1] = pt(uRight, v0);
    const [x2, y2] = pt(uRight, v1);
    const [x3, y3] = pt(uLeft, v1);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
  };

  ctx.save();

  // Outer bright mint-green glow halo integrated directly on the road
  traceQuad(-1.12, 1.12, -0.06, 1.06);
  ctx.fillStyle = 'rgba(52, 211, 153, 0.34)';
  ctx.fill();

  // Bright emerald-green translucent acceleration pad body
  traceQuad(-0.98, 0.98, 0, 1);
  ctx.fillStyle = 'rgba(16, 185, 129, 0.84)';
  ctx.fill();

  // Vivid neon-mint outer frame border
  ctx.strokeStyle = '#6EE7B7';
  ctx.lineWidth = Math.max(1.4, 3 * scale);
  ctx.stroke();

  // Inner bright highlight rim
  traceQuad(-0.88, 0.88, 0.04, 0.96);
  ctx.fillStyle = 'rgba(5, 150, 105, 0.45)';
  ctx.fill();

  // Three bold, luminous mint-white forward chevron arrows (matching reference image 3)
  const pulse = timeSec * 6.2;
  for (let i = 0; i < 3; i += 1) {
    const vBase = 0.09 + i * 0.27;
    const vWing = vBase + 0.095;
    const vNotch = vBase + 0.125;
    const vTip = vBase + 0.245;
    const wave = 0.5 + 0.5 * Math.sin(pulse - i * 1.45);

    const [bxL, byL] = pt(-0.68, vBase);
    const [nx, ny] = pt(0, vNotch);
    const [bxR, byR] = pt(0.68, vBase);
    const [wxR, wyR] = pt(0.68, vWing);
    const [tx, ty] = pt(0, vTip);
    const [wxL, wyL] = pt(-0.68, vWing);

    ctx.beginPath();
    ctx.moveTo(bxL, byL);
    ctx.lineTo(nx, ny);
    ctx.lineTo(bxR, byR);
    ctx.lineTo(wxR, wyR);
    ctx.lineTo(tx, ty);
    ctx.lineTo(wxL, wyL);
    ctx.closePath();

    ctx.fillStyle = wave > 0.58 ? '#ECFDF5' : wave > 0.3 ? '#A7F3D0' : '#6EE7B7';
    ctx.fill();
  }

  ctx.restore();
}

export function drawRoadBumper(
  ctx: CanvasRenderingContext2D,
  cxNear: number,
  syNear: number,
  halfWNear: number,
  cxFar: number,
  syFar: number,
  halfWFar: number,
  scale: number,
): void {
  if (halfWNear < 2) return;

  // Compact, bright low-poly 3D speed bump across the driving lane
  const bumpH = Math.max(3, 12.5 * scale);
  const tCrownA = 0.28;
  const tCrownB = 0.58;

  const cxA = cxNear + (cxFar - cxNear) * tCrownA;
  const hwA = halfWNear + (halfWFar - halfWNear) * tCrownA;
  const syA = syNear + (syFar - syNear) * tCrownA - bumpH * 0.92;

  const cxB = cxNear + (cxFar - cxNear) * tCrownB;
  const hwB = halfWNear + (halfWFar - halfWNear) * tCrownB;
  const syB = syNear + (syFar - syNear) * tCrownB - bumpH;

  const capFrac = 0.06;
  const bodyWNear = halfWNear * (1 - capFrac);
  const bodyWA = hwA * (1 - capFrac);
  const bodyWB = hwB * (1 - capFrac);
  const bodyWFar = halfWFar * (1 - capFrac);

  ctx.save();

  // Crisp contact shadow beneath the speed bump
  ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
  ctx.beginPath();
  ctx.moveTo(cxNear - halfWNear * 1.04, syNear + Math.max(1.2, 2.5 * scale));
  ctx.lineTo(cxNear + halfWNear * 1.04, syNear + Math.max(1.2, 2.5 * scale));
  ctx.lineTo(cxFar + halfWFar * 1.05, syFar - Math.max(1.5, 3 * scale));
  ctx.lineTo(cxFar - halfWFar * 1.05, syFar - Math.max(1.5, 3 * scale));
  ctx.closePath();
  ctx.fill();

  // Tapered end caps
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(cxNear + side * bodyWNear, syNear);
    ctx.lineTo(cxNear + side * halfWNear, syNear);
    ctx.lineTo(cxFar + side * halfWFar, syFar);
    ctx.lineTo(cxFar + side * bodyWFar, syFar);
    ctx.lineTo(cxB + side * bodyWB, syB);
    ctx.lineTo(cxA + side * bodyWA, syA);
    ctx.closePath();
    ctx.fill();
  }

  // Helper to clip & draw crisp, bright equal-width yellow & black diagonal stripes
  const drawStripedFace = (
    poly: [number, number][],
    yellowColor: string,
    shadeAlpha: number,
  ) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i += 1) {
      ctx.lineTo(poly[i][0], poly[i][1]);
    }
    ctx.closePath();
    ctx.clip();

    ctx.fillStyle = yellowColor;
    ctx.fill();

    const bandCount = 11;
    const stripeU = 2 / bandCount;
    const slantNear = bodyWNear * 0.22;
    const slantFar = bodyWFar * 0.22;
    ctx.fillStyle = '#111827';
    for (let i = -2; i <= bandCount + 1; i += 2) {
      const u0 = -1 + i * stripeU;
      const u1 = u0 + stripeU;
      const xN0 = cxNear + u0 * bodyWNear - slantNear;
      const xN1 = cxNear + u1 * bodyWNear - slantNear;
      const xF0 = cxFar + u0 * bodyWFar + slantFar;
      const xF1 = cxFar + u1 * bodyWFar + slantFar;
      ctx.beginPath();
      ctx.moveTo(xN0, syNear + 2);
      ctx.lineTo(xN1, syNear + 2);
      ctx.lineTo(xF1, syFar - bumpH - 4);
      ctx.lineTo(xF0, syFar - bumpH - 4);
      ctx.closePath();
      ctx.fill();
    }

    if (shadeAlpha > 0) {
      ctx.fillStyle = `rgba(15, 23, 42, ${shadeAlpha})`;
      ctx.fillRect(
        cxNear - halfWNear - 4,
        syB - 6,
        halfWNear * 2 + 8,
        syNear - syB + 10,
      );
    }

    ctx.restore();
  };

  drawStripedFace(
    [
      [cxB - bodyWB, syB],
      [cxB + bodyWB, syB],
      [cxFar + bodyWFar, syFar],
      [cxFar - bodyWFar, syFar],
    ],
    '#FACC15',
    0.04,
  );

  drawStripedFace(
    [
      [cxA - bodyWA, syA],
      [cxA + bodyWA, syA],
      [cxB + bodyWB, syB],
      [cxB - bodyWB, syB],
    ],
    '#FEF08A',
    0,
  );

  drawStripedFace(
    [
      [cxNear - bodyWNear, syNear],
      [cxNear + bodyWNear, syNear],
      [cxA + bodyWA, syA],
      [cxA - bodyWA, syA],
    ],
    '#FDE047',
    0.1,
  );

  // Bright daylight crown highlight line
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = Math.max(1, 1.6 * scale);
  ctx.beginPath();
  ctx.moveTo(cxA - bodyWA, syA);
  ctx.lineTo(cxA + bodyWA, syA);
  ctx.stroke();

  // Clean polygonal outline
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(0.9, 1.3 * scale);
  ctx.beginPath();
  ctx.moveTo(cxNear - bodyWNear, syNear);
  ctx.lineTo(cxNear + bodyWNear, syNear);
  ctx.lineTo(cxA + bodyWA, syA);
  ctx.lineTo(cxB + bodyWB, syB);
  ctx.lineTo(cxFar + bodyWFar, syFar);
  ctx.lineTo(cxFar - bodyWFar, syFar);
  ctx.lineTo(cxB - bodyWB, syB);
  ctx.lineTo(cxA - bodyWA, syA);
  ctx.closePath();
  ctx.stroke();

  ctx.restore();
}

export function drawOilSlick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  scale: number,
): void {
  const oh = Math.max(4, 15 * scale);
  ctx.save();
  ctx.translate(x, y);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.beginPath();
  ctx.ellipse(0, -oh * 0.4, width * 0.52, oh * 0.65, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.32)';
  ctx.lineWidth = Math.max(1, 1.6 * scale);
  ctx.beginPath();
  ctx.ellipse(-width * 0.08, -oh * 0.46, width * 0.3, oh * 0.32, -0.15, 0, Math.PI * 1.4);
  ctx.stroke();

  ctx.restore();
}

export function renderRoadSurface(
  ctx: CanvasRenderingContext2D,
  width: number,
  horizonY: number,
  groundH: number,
  track: TrackConfig,
  camDist: number,
  camX: number,
  roadCenterAtSelf: number,
  Z_NEAR: number,
  Z_FAR: number,
  roadScreenScaleX: number,
): {
  projectZ: (z: number) => { sy: number; scale: number };
  projectWorldX: (worldX: number, worldDist: number, scale: number) => number;
} {
  const projectZ = (z: number) => {
    const clampedZ = Math.max(Z_NEAR * 0.55, z);
    const scale = Z_NEAR / clampedZ;
    const sy = horizonY + groundH * scale;
    return { sy, scale };
  };

  const projectWorldX = (worldX: number, worldDist: number, scale: number) => {
    const curveDelta = (getRoadCenterOffset(track, worldDist) - roadCenterAtSelf) * 2.1;
    const lateralDelta = worldX - camX + curveDelta;
    return width / 2 + lateralDelta * roadScreenScaleX * scale;
  };

  // 1. Flat ground fill per map theme
  ctx.fillStyle = track.theme.turf;
  ctx.fillRect(0, horizonY, width, groundH + 2);

  // Fill pre-allocated road slice pool
  const pts = ROAD_SLICE_POOL;
  for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
    const t = i / ROAD_SLICE_COUNT;
    const z = Z_NEAR + (Z_FAR - Z_NEAR) * Math.pow(t, 1.48);
    const d = camDist + z;
    const { sy, scale } = projectZ(z);
    const pt = pts[i];
    pt.sy = sy;
    pt.scale = scale;
    pt.d = d;
    pt.cx = projectWorldX(getRoadCenterOffset(track, d), d, scale);
    pt.rW = track.roadHalfWidth * roadScreenScaleX * scale;
    pt.shW = (track.roadHalfWidth + 32) * roadScreenScaleX * scale;
    pt.curbW = 13 * roadScreenScaleX * scale;
  }

  // 2. Coastal Sprint: sandy beach on right side + blue ocean, sandy shoulder on left
  if (track.id === 'coastal') {
    const beachOffset = 38 * roadScreenScaleX;
    // Sandy beach strip on the right side
    ctx.fillStyle = '#FDE68A';
    ctx.beginPath();
    ctx.moveTo(pts[ROAD_SLICE_COUNT].cx + pts[ROAD_SLICE_COUNT].shW, pts[ROAD_SLICE_COUNT].sy);
    for (let i = ROAD_SLICE_COUNT - 1; i >= 0; i -= 1) {
      ctx.lineTo(pts[i].cx + pts[i].shW, pts[i].sy + 1);
    }
    ctx.lineTo(width, pts[0].sy + 1);
    ctx.lineTo(width, pts[ROAD_SLICE_COUNT].sy);
    ctx.closePath();
    ctx.fill();

    // Blue ocean extending to the right edge of screen
    ctx.fillStyle = '#0EA5E9';
    ctx.beginPath();
    ctx.moveTo(
      pts[ROAD_SLICE_COUNT].cx + pts[ROAD_SLICE_COUNT].shW + beachOffset * pts[ROAD_SLICE_COUNT].scale,
      pts[ROAD_SLICE_COUNT].sy,
    );
    for (let i = ROAD_SLICE_COUNT - 1; i >= 0; i -= 1) {
      ctx.lineTo(pts[i].cx + pts[i].shW + beachOffset * pts[i].scale, pts[i].sy + 1);
    }
    ctx.lineTo(width, pts[0].sy + 1);
    ctx.lineTo(width, pts[ROAD_SLICE_COUNT].sy);
    ctx.closePath();
    ctx.fill();

    // Clean flat white-cyan shoreline edge
    ctx.fillStyle = '#BAE6FD';
    ctx.beginPath();
    for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
      const seaX = pts[i].cx + pts[i].shW + beachOffset * pts[i].scale;
      const foamW = 6 * roadScreenScaleX * pts[i].scale;
      if (i === ROAD_SLICE_COUNT) ctx.moveTo(seaX - foamW, pts[i].sy);
      else ctx.lineTo(seaX - foamW, pts[i].sy + (i === 0 ? 1 : 0));
    }
    for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
      const seaX = pts[i].cx + pts[i].shW + beachOffset * pts[i].scale;
      ctx.lineTo(seaX, pts[i].sy + (i === 0 ? 1 : 0));
    }
    ctx.closePath();
    ctx.fill();
  }

  // 3. Roadside shoulder ribbon
  ctx.fillStyle = track.theme.shoulder;
  ctx.beginPath();
  for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
    const p = pts[i];
    if (i === ROAD_SLICE_COUNT) ctx.moveTo(p.cx - p.shW, p.sy);
    else ctx.lineTo(p.cx - p.shW, p.sy + (i === 0 ? 1 : 0));
  }
  for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
    const p = pts[i];
    ctx.lineTo(p.cx + p.shW, p.sy + (i === 0 ? 1 : 0));
  }
  ctx.closePath();
  ctx.fill();

  // 4. Base dark charcoal-grey asphalt road
  ctx.fillStyle = track.theme.asphalt;
  ctx.beginPath();
  for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
    const p = pts[i];
    if (i === ROAD_SLICE_COUNT) ctx.moveTo(p.cx - p.rW, p.sy);
    else ctx.lineTo(p.cx - p.rW, p.sy + (i === 0 ? 1 : 0));
  }
  for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
    const p = pts[i];
    ctx.lineTo(p.cx + p.rW, p.sy + (i === 0 ? 1 : 0));
  }
  ctx.closePath();
  ctx.fill();

  // 5. World-locked alternating dark-grey road sections, center white dashes, colorful curbs & safety poles
  const BAND_STEP = 110;
  const minDist = camDist + Z_NEAR * 0.65;
  const maxDist = camDist + Z_FAR;
  const firstBand = Math.floor(minDist / BAND_STEP) * BAND_STEP;

  for (let k = firstBand; k < maxDist; k += BAND_STEP) {
    const dNear = Math.max(minDist, k);
    const dFar = Math.min(maxDist, k + BAND_STEP);
    if (dFar <= dNear) continue;

    const bandIdx = Math.round(k / BAND_STEP);
    const isAlt = bandIdx % 2 === 0;

    const pNear = projectZ(dNear - camDist);
    const pFar = projectZ(dFar - camDist);
    const cxNear = projectWorldX(getRoadCenterOffset(track, dNear), dNear, pNear.scale);
    const cxFar = projectWorldX(getRoadCenterOffset(track, dFar), dFar, pFar.scale);
    const rWNear = track.roadHalfWidth * roadScreenScaleX * pNear.scale;
    const rWFar = track.roadHalfWidth * roadScreenScaleX * pFar.scale;
    const curbWNear = 13 * roadScreenScaleX * pNear.scale;
    const curbWFar = 13 * roadScreenScaleX * pFar.scale;
    const shWNear = (track.roadHalfWidth + 32) * roadScreenScaleX * pNear.scale;

    // Subtle alternating dark-grey rectangular road section
    if (isAlt) {
      ctx.fillStyle = track.theme.asphaltEdge;
      ctx.beginPath();
      ctx.moveTo(cxFar - rWFar, pFar.sy);
      ctx.lineTo(cxFar + rWFar, pFar.sy);
      ctx.lineTo(cxNear + rWNear, pNear.sy + 0.8);
      ctx.lineTo(cxNear - rWNear, pNear.sy + 0.8);
      ctx.closePath();
      ctx.fill();

      // Clear white dashed lane marking in center
      const dDashFar = Math.min(dFar, k + BAND_STEP * 0.78);
      if (dDashFar > dNear) {
        const pDF = projectZ(dDashFar - camDist);
        const cxDF = projectWorldX(getRoadCenterOffset(track, dDashFar), dDashFar, pDF.scale);
        const laneWFar = 5 * roadScreenScaleX * pDF.scale;
        const laneWNear = 5 * roadScreenScaleX * pNear.scale;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.moveTo(cxDF - laneWFar, pDF.sy);
        ctx.lineTo(cxDF + laneWFar, pDF.sy);
        ctx.lineTo(cxNear + laneWNear, pNear.sy + 0.6);
        ctx.lineTo(cxNear - laneWNear, pNear.sy + 0.6);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Map-themed colorful roadside curbs
    ctx.fillStyle = isAlt ? track.theme.curbA : track.theme.curbB;
    ctx.beginPath();
    ctx.moveTo(cxFar - rWFar - curbWFar, pFar.sy);
    ctx.lineTo(cxFar - rWFar, pFar.sy);
    ctx.lineTo(cxNear - rWNear, pNear.sy + 0.8);
    ctx.lineTo(cxNear - rWNear - curbWNear, pNear.sy + 0.8);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(cxFar + rWFar, pFar.sy);
    ctx.lineTo(cxFar + rWFar + curbWFar, pFar.sy);
    ctx.lineTo(cxNear + rWNear + curbWNear, pNear.sy + 0.8);
    ctx.lineTo(cxNear + rWNear, pNear.sy + 0.8);
    ctx.closePath();
    ctx.fill();

    // Simple white roadside safety poles at regular intervals
    if (bandIdx % 2 === 0 && dNear === k) {
      const poleW = Math.max(1.5, 4 * roadScreenScaleX * pNear.scale);
      const poleH = Math.max(4, 17 * pNear.scale);
      const capH = Math.max(1.5, 4 * pNear.scale);
      const capColor =
        track.id === 'coastal' ? '#EF4444' : track.id === 'canyon' ? '#EA580C' : '#22D3EE';

      const lx = cxNear - rWNear - curbWNear - 4 * pNear.scale;
      const rx = cxNear + rWNear + curbWNear + 4 * pNear.scale;

      ctx.fillStyle = '#F8FAFC';
      if (lx >= -20 && lx <= width + 20) {
        ctx.fillRect(lx - poleW * 0.5, pNear.sy - poleH, poleW, poleH);
      }
      if (rx >= -20 && rx <= width + 20) {
        ctx.fillRect(rx - poleW * 0.5, pNear.sy - poleH, poleW, poleH);
      }

      ctx.fillStyle = capColor;
      if (lx >= -20 && lx <= width + 20) {
        ctx.fillRect(lx - poleW * 0.5, pNear.sy - poleH, poleW, capH);
      }
      if (rx >= -20 && rx <= width + 20) {
        ctx.fillRect(rx - poleW * 0.5, pNear.sy - poleH, poleW, capH);
      }
    }

    // Coastal wooden fence posts
    if (track.id === 'coastal' && isAlt && dNear === k) {
      const postW = Math.max(1.5, 4.5 * roadScreenScaleX * pNear.scale);
      const postH = Math.max(3, 13 * pNear.scale);
      ctx.fillStyle = '#92400E';
      ctx.fillRect(cxNear - shWNear - postW * 0.5, pNear.sy - postH, postW, postH);
      ctx.fillRect(cxNear + shWNear - postW * 0.5, pNear.sy - postH, postW, postH);
    }
  }

  // 6. Simple solid white road boundary lines (left & right asphalt edges)
  ctx.fillStyle = '#FFFFFF';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
      const p = pts[i];
      const lineW = Math.max(1.2, 4 * roadScreenScaleX * p.scale);
      const xOuter = p.cx + side * p.rW;
      const xInner = xOuter - side * lineW;
      if (i === ROAD_SLICE_COUNT) ctx.moveTo(xInner, p.sy);
      else ctx.lineTo(xInner, p.sy + (i === 0 ? 1 : 0));
    }
    for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
      const p = pts[i];
      const xOuter = p.cx + side * p.rW;
      ctx.lineTo(xOuter, p.sy + (i === 0 ? 1 : 0));
    }
    ctx.closePath();
    ctx.fill();
  }

  // 7. Continuous simple roadside borders (Wooden fence on Coastal, Blue barrier on Speedway)
  if (track.id === 'coastal' || track.id === 'speedway') {
    const railHeight = track.id === 'speedway' ? 11 : 10;
    const railBeam = track.id === 'speedway' ? 8 : 3.5;
    const baseColor = track.id === 'speedway' ? '#1D4ED8' : '#B45309';
    const accentColor = track.id === 'speedway' ? '#38BDF8' : '#D97706';

    for (const side of [-1, 1]) {
      ctx.fillStyle = baseColor;
      ctx.beginPath();
      for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
        const p = pts[i];
        const gx = p.cx + side * p.shW;
        const rH = Math.max(1.8, railHeight * p.scale);
        if (i === ROAD_SLICE_COUNT) ctx.moveTo(gx, p.sy - rH);
        else ctx.lineTo(gx, p.sy - rH);
      }
      for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
        const p = pts[i];
        const gx = p.cx + side * p.shW;
        const rH = Math.max(1.8, railHeight * p.scale);
        const rB = Math.max(1.4, railBeam * p.scale);
        ctx.lineTo(gx, p.sy - rH + rB);
      }
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = accentColor;
      ctx.beginPath();
      for (let i = ROAD_SLICE_COUNT; i >= 0; i -= 1) {
        const p = pts[i];
        const gx = p.cx + side * p.shW;
        const rH = Math.max(1.8, railHeight * p.scale);
        if (i === ROAD_SLICE_COUNT) ctx.moveTo(gx, p.sy - rH - 0.8);
        else ctx.lineTo(gx, p.sy - rH - 0.8);
      }
      for (let i = 0; i <= ROAD_SLICE_COUNT; i += 1) {
        const p = pts[i];
        const gx = p.cx + side * p.shW;
        const rH = Math.max(1.8, railHeight * p.scale);
        const rB = Math.max(1.2, railBeam * 0.35 * p.scale);
        ctx.lineTo(gx, p.sy - rH + rB);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Speedway small cyan rectangular light panels mounted on the blue roadside barriers
    if (track.id === 'speedway') {
      ctx.fillStyle = '#22D3EE';
      for (let k = firstBand; k < maxDist; k += BAND_STEP * 2) {
        const dNear = Math.max(minDist, k);
        const dMid = Math.min(maxDist, k + BAND_STEP * 0.55);
        if (dMid <= dNear) continue;

        const pNear = projectZ(dNear - camDist);
        const pMid = projectZ(dMid - camDist);
        const cxNear = projectWorldX(getRoadCenterOffset(track, dNear), dNear, pNear.scale);
        const cxMid = projectWorldX(getRoadCenterOffset(track, dMid), dMid, pMid.scale);
        const shWNear = (track.roadHalfWidth + 32) * roadScreenScaleX * pNear.scale;
        const shWMid = (track.roadHalfWidth + 32) * roadScreenScaleX * pMid.scale;
        const yTopNear = pNear.sy - Math.max(1.8, 11 * pNear.scale) * 0.62;
        const yBotNear = yTopNear + Math.max(1.4, 3.2 * pNear.scale);
        const yTopMid = pMid.sy - Math.max(1.8, 11 * pMid.scale) * 0.62;
        const yBotMid = yTopMid + Math.max(1.2, 3.2 * pMid.scale);

        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(cxMid + side * shWMid, yTopMid);
          ctx.lineTo(cxNear + side * shWNear, yTopNear);
          ctx.lineTo(cxNear + side * shWNear, yBotNear);
          ctx.lineTo(cxMid + side * shWMid, yBotMid);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }

  return { projectZ, projectWorldX };
}

function drawFlatTrophyIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  ctx.strokeStyle = '#FDE047';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(-9, -4, 4.5, Math.PI * 0.5, Math.PI * 1.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(9, -4, 4.5, -Math.PI * 0.5, Math.PI * 0.5);
  ctx.stroke();

  ctx.fillStyle = '#FACC15';
  ctx.beginPath();
  ctx.moveTo(-9, -10);
  ctx.lineTo(9, -10);
  ctx.lineTo(6.5, 2);
  ctx.lineTo(-6.5, 2);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#EAB308';
  ctx.fillRect(-2.5, 2, 5, 5);
  ctx.fillStyle = '#FDE047';
  ctx.beginPath();
  ctx.roundRect(-7, 7, 14, 4, 1.5);
  ctx.fill();
  ctx.restore();
}

function drawArcadeFireworks(
  ctx: CanvasRenderingContext2D,
  width: number,
  horizonY: number,
  finishT: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, horizonY);
  ctx.clip();
  ctx.lineCap = 'round';

  const bursts = [
    { xRatio: 0.2, yRatio: 0.34, delay: 0.12, period: 1.7, color: '#FACC15' },
    { xRatio: 0.8, yRatio: 0.3, delay: 0.55, period: 1.85, color: '#38BDF8' },
    { xRatio: 0.5, yRatio: 0.24, delay: 1.0, period: 2.0, color: '#FB7185' },
  ];

  for (let b = 0; b < bursts.length; b += 1) {
    const cfg = bursts[b];
    if (finishT < cfg.delay) continue;
    const cycle = ((finishT - cfg.delay) % cfg.period) / cfg.period;
    if (cycle > 0.72) continue;
    const p = cycle / 0.72;
    const alpha = p < 0.25 ? p / 0.25 : 1 - (p - 0.25) / 0.75;
    const cx = width * cfg.xRatio;
    const cy = horizonY * cfg.yRatio;
    const rOuter = 10 + p * 36;
    const rInner = Math.max(4, rOuter * 0.45);

    ctx.globalAlpha = Math.max(0, alpha * 0.9);
    ctx.strokeStyle = cfg.color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * Math.PI * 2 + b * 0.35;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ctx.moveTo(cx + ca * rInner, cy + sa * rInner);
      ctx.lineTo(cx + ca * rOuter, cy + sa * rOuter);
    }
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * Math.PI * 2 + b * 0.35;
      ctx.fillRect(cx + Math.cos(a) * (rOuter + 3) - 1.5, cy + Math.sin(a) * (rOuter + 3) - 1.5, 3, 3);
    }
  }
  ctx.restore();
}

function drawVictoryBanner(
  ctx: CanvasRenderingContext2D,
  width: number,
  barH: number,
  titleText: string,
  subtitleText: string,
  accentColor: string,
  finishT: number,
): void {
  const slideT = Math.min(1, finishT / 0.42);
  const eased = 1 - Math.pow(1 - slideT, 3);
  const bannerY = barH + 10 - (1 - eased) * 44;

  ctx.save();
  ctx.globalAlpha = eased;
  ctx.font = '800 18px "Bricolage Grotesque", "Plus Jakarta Sans", sans-serif';
  const titleW = ctx.measureText(titleText).width;
  ctx.font = '600 11px "JetBrains Mono", monospace';
  const subW = ctx.measureText(subtitleText).width;
  const pillW = Math.max(titleW + 58, subW + 44, 210);
  const pillH = 52;
  const pillX = width / 2 - pillW / 2;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(pillX, bannerY, pillW, pillH, 14);
  ctx.fill();

  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.stroke();

  drawFlatTrophyIcon(ctx, pillX + 24, bannerY + 25, 0.95);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 17px "Bricolage Grotesque", "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(titleText, width / 2 + 12, bannerY + 25);

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '600 10.5px "JetBrains Mono", monospace';
  ctx.fillText(subtitleText, width / 2 + 12, bannerY + 42);
  ctx.restore();
}

export function RaceCanvas({
  room,
  yourSlot,
  cameraView = 'cockpit',
  fullScreen = false,
}: RaceCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const roomRef = useRef<RoomState>(room);
  const yourSlotRef = useRef<PlayerSlot>(yourSlot);
  const cameraViewRef = useRef<CameraViewMode>(cameraView);
  const lastSyncRef = useRef<number>(performance.now());
  const boostParticlesRef = useRef<BoostParticle[]>(
    Array.from({ length: BOOST_PARTICLE_POOL_SIZE }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 0.5,
      color: BOOST_PARTICLE_COLORS[0],
      size: 2.5,
    })),
  );
  const boostParticleCursorRef = useRef<number>(0);
  const prevSelfBoostRef = useRef<boolean>(false);
  const prevOppBoostRef = useRef<boolean>(false);
  const selfBoostHopRef = useRef<number>(0);
  const oppBoostHopRef = useRef<number>(0);
  const boostBurstTimerRef = useRef<number>(0);
  const finishElapsedRef = useRef<number>(0);
  const confettiBurstStageRef = useRef<number>(0);
  const camBankRef = useRef<number>(0);
  const renderCarsRef = useRef<Record<PlayerSlot, RenderCar | null>>({
    P1: null,
    P2: null,
  });

  useEffect(() => {
    cameraViewRef.current = cameraView;
  }, [cameraView]);

  useEffect(() => {
    roomRef.current = room;
    yourSlotRef.current = yourSlot;
    lastSyncRef.current = performance.now();

    const syncCar = (slot: PlayerSlot, source: RacerState | null) => {
      if (!source) {
        renderCarsRef.current[slot] = null;
        return;
      }
      const current = renderCarsRef.current[slot];
      if (!current || room.status === 'WAITING' || room.status === 'INTRO' || room.status === 'COUNTDOWN') {
        renderCarsRef.current[slot] = {
          x: source.x,
          distance: source.distance,
          vx: source.vx,
          heading: source.heading,
          speed: source.speed,
          nitro: source.nitro,
          isNitroActive: source.isNitroActive,
          isBoostingPad: source.isBoostingPad,
          isDrafting: source.isDrafting,
          isOffRoad: source.isOffRoad,
          isBraking: source.isBraking,
          hitCooldown: source.hitCooldown,
          stopTimer: source.stopTimer,
        };
      }
    };

    syncCar('P1', room.players.P1);
    syncCar('P2', room.players.P2);
  }, [room, yourSlot]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = canvas.clientWidth;
    let height = canvas.clientHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const updateSize = () => {
      if (!canvas) return;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(canvas);

    let rafId = 0;
    let prevFrame = performance.now();

    const spawnBoostParticles = (originX: number, originY: number, count: number) => {
      const particles = boostParticlesRef.current;
      for (let i = 0; i < count; i += 1) {
        const slotIdx = boostParticleCursorRef.current;
        boostParticleCursorRef.current = (slotIdx + 1) % BOOST_PARTICLE_POOL_SIZE;
        const p = particles[slotIdx];
        const spreadAngle = -Math.PI * 0.5 + (Math.random() - 0.5) * 2.2;
        const speed = 110 + Math.random() * 240;
        p.active = true;
        p.x = originX + (Math.random() - 0.5) * width * 0.24;
        p.y = originY + (Math.random() - 0.5) * 16;
        p.vx = Math.cos(spreadAngle) * speed * 1.4;
        p.vy = Math.sin(spreadAngle) * speed;
        p.life = 0.34 + Math.random() * 0.22;
        p.maxLife = 0.56;
        p.color = BOOST_PARTICLE_COLORS[(slotIdx + i) % BOOST_PARTICLE_COLORS.length];
        p.size = 2.2 + Math.random() * 2.4;
      }
    };

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevFrame) / 1000));
      prevFrame = now;
      const timeSec = now / 1000;

      const spawnConfettiBurst = (count: number, stage: number) => {
        for (let i = 0; i < count && i < CONFETTI_POOL_SIZE; i += 1) {
          const piece = CONFETTI_POOL[i];
          piece.active = true;
          piece.x = width * (0.14 + Math.random() * 0.72);
          piece.y = stage === 1 ? height * 0.16 : -10 - Math.random() * 40;
          piece.vx = (Math.random() - 0.5) * 260;
          piece.vy = stage === 1 ? -140 - Math.random() * 140 : 65 + Math.random() * 110;
          piece.rot = Math.random() * Math.PI * 2;
          piece.vrot = (Math.random() - 0.5) * 9;
          piece.size = 4.5 + Math.random() * 4.5;
          piece.color = CONFETTI_COLORS[(i + stage * 2) % CONFETTI_COLORS.length];
        }
      };

      const currentRoom = roomRef.current;
      const track = TRACKS[currentRoom.trackId];
      const selfSlot = yourSlotRef.current;
      const opponentSlot: PlayerSlot = selfSlot === 'P1' ? 'P2' : 'P1';
      const isFinished = currentRoom.status === 'FINISHED';

      if (isFinished) {
        finishElapsedRef.current += dt;
      } else {
        finishElapsedRef.current = 0;
        confettiBurstStageRef.current = 0;
        for (let i = 0; i < CONFETTI_POOL_SIZE; i += 1) {
          CONFETTI_POOL[i].active = false;
        }
      }
      const finishT = finishElapsedRef.current;

      const interp = (slot: PlayerSlot, target: RacerState | null) => {
        const rc = renderCarsRef.current[slot];
        if (!target || !rc) return;

        // Smooth 60fps dead-reckoning + gentle network error correction
        if (currentRoom.status === 'RACING' && target.stopTimer <= 0) {
          rc.distance += rc.speed * dt;
          rc.x += rc.vx * dt;
        }
        const elapsedSinceSync =
          currentRoom.status === 'RACING'
            ? Math.min(0.14, Math.max(0, (now - lastSyncRef.current) / 1000))
            : 0;
        const targetDist = target.distance + target.speed * elapsedSinceSync;
        const targetX = target.x + target.vx * elapsedSinceSync;

        if (Math.abs(targetDist - rc.distance) > 260) {
          rc.distance = targetDist;
          rc.x = targetX;
        } else {
          const corr = 1 - Math.exp(-14 * dt);
          rc.distance += (targetDist - rc.distance) * corr;
          rc.x += (targetX - rc.x) * corr;
        }

        const steerBlend = 1 - Math.exp(-16 * dt);
        rc.vx += (target.vx - rc.vx) * steerBlend;
        rc.heading += (target.heading - rc.heading) * steerBlend;
        rc.speed += (target.speed - rc.speed) * steerBlend;
        rc.nitro = target.nitro;
        rc.isNitroActive = target.isNitroActive;
        rc.isBoostingPad = target.isBoostingPad;
        rc.isDrafting = target.isDrafting;
        rc.isOffRoad = target.isOffRoad;
        rc.isBraking = target.isBraking;
        rc.hitCooldown = target.hitCooldown;
        rc.stopTimer = target.stopTimer;
      };

      interp('P1', currentRoom.players.P1);
      interp('P2', currentRoom.players.P2);

      const selfRender = renderCarsRef.current[selfSlot] ?? renderCarsRef.current.P1;
      const oppRender = renderCarsRef.current[opponentSlot];
      const oppState = currentRoom.players[opponentSlot];

      // During FINISHED, coast winner & runner-up visually past the finish arch so stunts & camera orbit glide smoothly
      const winnerSlot: PlayerSlot | null =
        currentRoom.winnerSlot === 'P1' || currentRoom.winnerSlot === 'P2'
          ? currentRoom.winnerSlot
          : null;
      const isDrawFinish = isFinished && currentRoom.winnerSlot === 'DRAW';

      const computeVictoryCoastAndStunt = (
        slot: PlayerSlot,
        car: RenderCar | null,
      ): { dist: number; x: number; stunt: CarStuntState; celebrate: number } => {
        if (!car) {
          return { dist: 0, x: 0, stunt: { jumpY: 0, roll: 0, spinPhase: 0 }, celebrate: 0 };
        }
        const isWinnerCar = isFinished && (isDrawFinish || winnerSlot === slot);
        if (!isFinished) {
          return {
            dist: car.distance,
            x: car.x,
            stunt: { jumpY: 0, roll: car.heading * 0.24, spinPhase: 0 },
            celebrate: 0,
          };
        }
        const coastDist = isWinnerCar
          ? track.length + Math.min(580, finishT * 200)
          : Math.min(car.distance + finishT * 115, track.length + Math.min(260, finishT * 115) - 70);
        const roadCenterAtCoast = getRoadCenterOffset(track, coastDist);

        if (!isWinnerCar) {
          return {
            dist: coastDist,
            x: car.x + (roadCenterAtCoast + (slot === 'P1' ? -48 : 48) - car.x) * Math.min(1, finishT * 1.4),
            stunt: { jumpY: 0, roll: 0, spinPhase: 0 },
            celebrate: 0,
          };
        }

        // Winner Stunt Choreography:
        // Phase A (0.15s - 1.15s): 360-degree mid-air spin jump!
        let jumpY = 0;
        let spinPhase = 0;
        let roll = 0;
        let swerveOffset = 0;

        if (finishT >= 0.15 && finishT <= 1.15) {
          const u = (finishT - 0.15) / 1.0;
          jumpY = Math.sin(u * Math.PI) * 62;
          spinPhase = u;
          roll = Math.sin(u * Math.PI * 2) * 0.15;
        } else if (finishT > 1.15 && finishT <= 2.95) {
          // Phase B (1.15s - 2.95s): Victory zig-zag drift wave
          const driftT = finishT - 1.15;
          const env = Math.sin(Math.min(1, driftT / 1.8) * Math.PI);
          swerveOffset = Math.sin(driftT * 4.4) * Math.min(64, track.roadHalfWidth * 0.38) * env;
          roll = Math.cos(driftT * 4.4) * 0.13 * env;
        } else if (finishT > 2.95) {
          // Gentle celebratory bounce cruise
          jumpY = Math.abs(Math.sin((finishT - 2.95) * 3.2)) * 8;
        }

        const celebrate =
          finishT > 1.25 ? Math.min(1, (finishT - 1.25) / 0.45) : 0;

        const baseTargetX = isDrawFinish ? roadCenterAtCoast + (slot === 'P1' ? -52 : 52) : roadCenterAtCoast;
        const xBlend = Math.min(1, finishT * 2.2);
        const visualX = car.x * (1 - xBlend) + baseTargetX * xBlend + swerveOffset;

        return {
          dist: coastDist,
          x: visualX,
          stunt: { jumpY, roll, spinPhase },
          celebrate,
        };
      };

      const selfVictory = computeVictoryCoastAndStunt(selfSlot, selfRender);
      const oppVictory = computeVictoryCoastAndStunt(opponentSlot, oppRender);

      // Mid-race stunt timers (Boost-pad launch hop & Bumper-hit spin bounce)
      if (selfRender && currentRoom.status === 'RACING') {
        if (selfRender.isBoostingPad && !prevSelfBoostRef.current) {
          boostBurstTimerRef.current = 0.72;
          selfBoostHopRef.current = 0.42;
          spawnBoostParticles(width * 0.5, height * 0.8, 12);
        } else if (selfRender.isBoostingPad) {
          boostBurstTimerRef.current = Math.max(boostBurstTimerRef.current, 0.35);
          if (Math.random() < 0.35) {
            spawnBoostParticles(width * 0.5, height * 0.82, 1);
          }
        }
        prevSelfBoostRef.current = selfRender.isBoostingPad;
      } else {
        prevSelfBoostRef.current = false;
        boostBurstTimerRef.current = 0;
        selfBoostHopRef.current = 0;
      }

      if (oppRender && currentRoom.status === 'RACING') {
        if (oppRender.isBoostingPad && !prevOppBoostRef.current) {
          oppBoostHopRef.current = 0.42;
        }
        prevOppBoostRef.current = oppRender.isBoostingPad;
      } else {
        prevOppBoostRef.current = false;
        oppBoostHopRef.current = 0;
      }

      selfBoostHopRef.current = Math.max(0, selfBoostHopRef.current - dt);
      oppBoostHopRef.current = Math.max(0, oppBoostHopRef.current - dt);
      boostBurstTimerRef.current = Math.max(0, boostBurstTimerRef.current - dt);

      const computeRaceStunt = (car: RenderCar | null, boostHopTimer: number): CarStuntState => {
        if (!car) return { jumpY: 0, roll: 0, spinPhase: 0 };
        if (car.stopTimer > 1.35) {
          const u = Math.min(1, Math.max(0, (2.0 - car.stopTimer) / 0.65));
          return {
            jumpY: Math.sin(u * Math.PI) * 28,
            roll: Math.sin(u * Math.PI * 2) * 0.14,
            spinPhase: u,
          };
        }
        if (boostHopTimer > 0) {
          const u = 1 - boostHopTimer / 0.42;
          return {
            jumpY: Math.sin(u * Math.PI) * 22,
            roll: car.heading * 0.28,
            spinPhase: 0,
          };
        }
        return { jumpY: 0, roll: car.heading * 0.24, spinPhase: 0 };
      };

      const selfStunt = isFinished
        ? selfVictory.stunt
        : computeRaceStunt(selfRender, selfBoostHopRef.current);
      const oppStunt = isFinished
        ? oppVictory.stunt
        : computeRaceStunt(oppRender, oppBoostHopRef.current);

      // Confetti & landing sparkle bursts during FINISHED
      if (isFinished) {
        if (confettiBurstStageRef.current === 0 && finishT >= 0.04) {
          confettiBurstStageRef.current = 1;
          spawnConfettiBurst(38, 1);
        } else if (confettiBurstStageRef.current === 1 && finishT >= 1.12) {
          confettiBurstStageRef.current = 2;
          spawnConfettiBurst(CONFETTI_POOL_SIZE, 2);
          spawnBoostParticles(width * 0.5, height * 0.68, 18);
        }
      }

      const viewMode = isFinished ? 'chase' : cameraViewRef.current;

      // Crisp Smooth Intro Camera Sweep (1.2s)
      const isIntro = currentRoom.status === 'INTRO';
      const introT = isIntro ? Math.min(1, currentRoom.elapsedMs / 1200) : 1;
      let introCamBlend = 0;
      if (isIntro) {
        if (introT < 0.25) {
          const u = introT / 0.25;
          introCamBlend = u * u * (3 - 2 * u);
        } else if (introT < 0.72) {
          introCamBlend = 1;
        } else {
          const u = 1 - (introT - 0.72) / 0.28;
          introCamBlend = u * u * (3 - 2 * u);
        }
      }

      // Camera target & cinematic hero orbit on FINISHED
      const focusVictory =
        isFinished && winnerSlot && winnerSlot !== selfSlot && oppRender ? oppVictory : selfVictory;
      const baseCamDist = isFinished ? focusVictory.dist : selfRender ? selfRender.distance : 0;
      const baseSelfX = isFinished ? focusVictory.x : selfRender ? selfRender.x : 0;

      const finishCamBlend = isFinished ? Math.min(1, finishT / 0.7) : 0;
      const finishDistPull = isFinished
        ? -175 - Math.sin(Math.min(1, finishT / 1.5) * Math.PI) * 58
        : 0;
      const modeDistOffset = isFinished
        ? finishDistPull
        : viewMode === 'chase'
          ? -155
          : viewMode === 'hood'
            ? 8
            : 0;
      const camDist = baseCamDist + modeDistOffset * (1 - introCamBlend) - 210 * introCamBlend;
      const roadCenterAtSelf = getRoadCenterOffset(track, Math.max(0, camDist));
      const finishOrbitOffset = isFinished ? Math.sin(finishT * 0.9) * 38 * finishCamBlend : 0;
      const modeCamX =
        viewMode === 'chase'
          ? baseSelfX * 0.72 + roadCenterAtSelf * 0.28 + finishOrbitOffset
          : baseSelfX;
      const camX = modeCamX * (1 - introCamBlend) + roadCenterAtSelf * introCamBlend;

      // Subtle dynamic cinematography banking (turn tilt during racing, hero sway during celebration)
      const targetCamBank = isFinished
        ? Math.sin(finishT * 0.9) * 0.022 * finishCamBlend
        : currentRoom.status === 'RACING' && selfRender
          ? Math.max(-0.018, Math.min(0.018, selfRender.heading * 0.048))
          : 0;
      camBankRef.current += (targetCamBank - camBankRef.current) * (1 - Math.exp(-8 * dt));

      const baseHorizonY = viewMode === 'hood' ? height * 0.365 : height * 0.39;
      const boostPitchLift =
        !isFinished && (viewMode === 'cockpit' || viewMode === 'hood') ? selfStunt.jumpY * 0.35 : 0;
      const horizonY = baseHorizonY + boostPitchLift;
      const groundH = height - horizonY;
      const Z_NEAR = 115;
      const Z_FAR = 1650;
      const roadScreenScaleX = (width * 0.36) / 172;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Apply subtle horizon banking for dynamic cinematography
      ctx.save();
      if (Math.abs(camBankRef.current) > 0.0004) {
        ctx.translate(width / 2, horizonY);
        ctx.rotate(camBankRef.current);
        ctx.scale(1.035, 1.035);
        ctx.translate(-width / 2, -horizonY);
      }

      // 1. Static Cached Map Backdrop (Single Blit)
      drawMapBackdrop(ctx, width, horizonY, track, roadCenterAtSelf, timeSec);

      // 1b. Flat 2D Arcade Fireworks in Upper Sky during Victory Celebration
      if (isFinished) {
        drawArcadeFireworks(ctx, width, horizonY, finishT);
      }

      // 2. Road Surface (Pooled Slices)
      const { projectZ, projectWorldX } = renderRoadSurface(
        ctx,
        width,
        horizonY,
        groundH,
        track,
        camDist,
        camX,
        roadCenterAtSelf,
        Z_NEAR,
        Z_FAR,
        roadScreenScaleX,
      );

      // 2b. Flat Speed-Up Boost Pads Painted Directly on the Asphalt (Pooled)
      let padCount = 0;
      for (let i = 0; i < track.boostPads.length; i += 1) {
        const pad = track.boostPads[i];
        const zNearPad = pad.distance - 38 - camDist;
        const zFarPad = pad.distance + 44 - camDist;
        if (zFarPad >= Z_NEAR * 0.68 && zNearPad <= Z_FAR && padCount < VISIBLE_PAD_POOL_SIZE) {
          VISIBLE_PAD_POOL[padCount] = i;
          padCount += 1;
        }
      }
      for (let i = 1; i < padCount; i += 1) {
        const idx = VISIBLE_PAD_POOL[i];
        const keyDist = track.boostPads[idx].distance;
        let j = i - 1;
        while (j >= 0 && track.boostPads[VISIBLE_PAD_POOL[j]].distance < keyDist) {
          VISIBLE_PAD_POOL[j + 1] = VISIBLE_PAD_POOL[j];
          j -= 1;
        }
        VISIBLE_PAD_POOL[j + 1] = idx;
      }
      for (let i = 0; i < padCount; i += 1) {
        const pad = track.boostPads[VISIBLE_PAD_POOL[i]];
        const zNear = Math.max(Z_NEAR * 0.56, pad.distance - 38 - camDist);
        const zFar = Math.min(Z_FAR * 1.04, pad.distance + 44 - camDist);
        if (zFar <= zNear) continue;

        const dNear = camDist + zNear;
        const dFar = camDist + zFar;
        const pNear = projectZ(zNear);
        const pFar = projectZ(zFar);
        const cxNear = projectWorldX(
          getRoadCenterOffset(track, dNear) + pad.laneOffset * track.roadHalfWidth,
          dNear,
          pNear.scale,
        );
        const cxFar = projectWorldX(
          getRoadCenterOffset(track, dFar) + pad.laneOffset * track.roadHalfWidth,
          dFar,
          pFar.scale,
        );
        const halfWNear = pad.width * 0.5 * roadScreenScaleX * pNear.scale;
        const halfWFar = pad.width * 0.5 * roadScreenScaleX * pFar.scale;

        drawSpeedBoostPad(
          ctx,
          cxNear,
          pNear.sy,
          halfWNear,
          cxFar,
          pFar.sy,
          halfWFar,
          pNear.scale,
          timeSec,
        );
      }

      // 3. Perspective Objects Back-to-Front (Zero-Allocation Object Pool + Off-screen Culling)
      let drawableCount = 0;
      const acquireDrawable = (): PooledDrawable | null => {
        if (drawableCount >= DRAWABLE_POOL_SIZE) return null;
        const slot = DRAWABLE_POOL[drawableCount];
        drawableCount += 1;
        return slot;
      };

      const PROP_SPACING = 260;
      const firstPropDist = Math.ceil((camDist + Z_NEAR) / PROP_SPACING) * PROP_SPACING;
      for (let d = firstPropDist; d < camDist + Z_FAR; d += PROP_SPACING) {
        if (d < 0) continue;
        const z = d - camDist;
        const { sy, scale } = projectZ(z);
        if (scale < 0.04) continue;
        const roadCenter = getRoadCenterOffset(track, d);
        const propIdx = Math.round(d / PROP_SPACING);
        for (const side of [-1, 1]) {
          // On coastal, keep right-side scenery on the sandy beach shoulder so ocean stays clear
          const offsetFromEdge = track.id === 'coastal' && side === 1 ? 56 : 88;
          const worldX = roadCenter + side * (track.roadHalfWidth + offsetFromEdge);
          const sx = projectWorldX(worldX, d, scale);
          // Cull roadside objects outside the visible viewport
          if (sx < -110 * scale || sx > width + 110 * scale) continue;
          const item = acquireDrawable();
          if (!item) break;
          item.z = z;
          item.kind = 'prop';
          item.trackId = track.id;
          item.side = side;
          item.sx = sx;
          item.sy = sy;
          item.scale = scale * 1.12;
          item.propIdx = propIdx;
        }
      }

      // Clean Crisp White Start Line
      if (0 >= camDist - 60 && 0 <= camDist + Z_FAR) {
        const z = Math.max(Z_NEAR, 0 - camDist + Z_NEAR * 1.35);
        const { sy, scale } = projectZ(z);
        const rc = getRoadCenterOffset(track, 0);
        const sxLeft = projectWorldX(rc - track.roadHalfWidth, 0, scale);
        const sxRight = projectWorldX(rc + track.roadHalfWidth, 0, scale);
        const item = acquireDrawable();
        if (item) {
          item.z = z;
          item.kind = 'startLine';
          item.cxNear = sxLeft;
          item.cxFar = sxRight;
          item.sy = sy;
          item.scale = scale;
        }
      }

      // Finish Banner Arch
      if (track.length >= camDist + Z_NEAR && track.length <= camDist + Z_FAR) {
        const z = track.length - camDist;
        const { sy, scale } = projectZ(z);
        const rc = getRoadCenterOffset(track, track.length);
        const sxLeft = projectWorldX(rc - track.roadHalfWidth, track.length, scale);
        const sxRight = projectWorldX(rc + track.roadHalfWidth, track.length, scale);
        const item = acquireDrawable();
        if (item) {
          item.z = z;
          item.kind = 'finishArch';
          item.cxNear = sxLeft;
          item.cxFar = sxRight;
          item.sy = sy;
          item.scale = scale;
        }
      }

      // Low-Profile Road Bumps & Oil Obstacles
      for (let i = 0; i < track.obstacles.length; i += 1) {
        const obs = track.obstacles[i];
        const z = obs.distance - camDist;
        if (z < Z_NEAR * 0.72 || z > Z_FAR) continue;

        if (obs.kind === 'barrier') {
          const zNear = Math.max(Z_NEAR * 0.58, obs.distance - 14 - camDist);
          const zFar = Math.min(Z_FAR * 1.03, obs.distance + 16 - camDist);
          if (zFar <= zNear) continue;

          const dNear = camDist + zNear;
          const dFar = camDist + zFar;
          const pNear = projectZ(zNear);
          const pFar = projectZ(zFar);
          const cxNear = projectWorldX(
            getRoadCenterOffset(track, dNear) + obs.laneOffset * track.roadHalfWidth,
            dNear,
            pNear.scale,
          );
          const cxFar = projectWorldX(
            getRoadCenterOffset(track, dFar) + obs.laneOffset * track.roadHalfWidth,
            dFar,
            pFar.scale,
          );
          const halfWNear = obs.width * 0.5 * roadScreenScaleX * pNear.scale;
          const halfWFar = obs.width * 0.5 * roadScreenScaleX * pFar.scale;

          const item = acquireDrawable();
          if (item) {
            item.z = z;
            item.kind = 'bumper';
            item.cxNear = cxNear;
            item.syNear = pNear.sy;
            item.halfWNear = halfWNear;
            item.cxFar = cxFar;
            item.syFar = pFar.sy;
            item.halfWFar = halfWFar;
            item.scale = pNear.scale;
          }
        } else {
          const { sy, scale } = projectZ(z);
          const ox = projectWorldX(
            getRoadCenterOffset(track, obs.distance) + obs.laneOffset * track.roadHalfWidth,
            obs.distance,
            scale,
          );
          const item = acquireDrawable();
          if (item) {
            item.z = z;
            item.kind = 'oil';
            item.sx = ox;
            item.sy = sy;
            item.width = obs.width * roadScreenScaleX * scale;
            item.scale = scale;
          }
        }
      }

      // Driver poses during start-line INTRO & COUNTDOWN
      const selfState = currentRoom.players[selfSlot];
      const lookWindow =
        isIntro && introT > 0.12 && introT < 0.85
          ? Math.sin(Math.min(1, (introT - 0.12) / 0.16) * (Math.PI / 2))
          : 0;
      const p2ThumbWave =
        isIntro && introT > 0.25 && introT < 0.82
          ? Math.sin(Math.min(1, (introT - 0.25) / 0.18) * (Math.PI / 2)) *
            (introT > 0.72 ? Math.max(0, 1 - (introT - 0.72) / 0.1) : 1)
          : 0;

      const hasStartPose = currentRoom.status === 'INTRO' || currentRoom.status === 'COUNTDOWN';
      const carAnchorZ = viewMode === 'chase' && !isIntro ? 0 : Z_NEAR * 1.45;
      const showSelfCar = (viewMode === 'chase' && !isIntro) || (isIntro && introCamBlend > 0.12);

      // Self Car (visible in Chase view, victory cinema, and during slow-mo INTRO pull-back)
      if (showSelfCar && selfRender && selfState) {
        const renderSelfDist = isFinished ? selfVictory.dist : selfRender.distance;
        const renderSelfX = isFinished ? selfVictory.x : selfRender.x;
        const selfZ = renderSelfDist - camDist + carAnchorZ;
        if (selfZ >= Z_NEAR * 0.55 && selfZ <= Z_FAR) {
          const { sy, scale } = projectZ(selfZ);
          const sx = projectWorldX(renderSelfX, renderSelfDist, scale);
          const oppX = oppRender ? (isFinished ? oppVictory.x : oppRender.x) : -renderSelfX;
          const dirToOther = renderSelfX < oppX ? 1 : -1;
          const item = acquireDrawable();
          if (item) {
            item.z = selfZ;
            item.kind = 'car';
            item.sx = sx;
            item.sy = sy;
            item.scale = scale * 1.15;
            item.carRender = selfRender;
            item.carSlot = selfSlot;
            item.carLabel = selfState.name;
            item.hasPose = hasStartPose || selfVictory.celebrate > 0.05;
            item.poseLook = dirToOther * lookWindow;
            item.poseThumb = selfSlot === 'P2' ? p2ThumbWave : 0;
            item.poseCelebrate = selfVictory.celebrate;
            item.stuntJumpY = selfStunt.jumpY;
            item.stuntRoll = selfStunt.roll;
            item.stuntSpin = selfStunt.spinPhase;
          }
        }
      }

      // Opponent Car (visible ahead or beside on grid/road)
      if (oppRender && oppState) {
        const renderOppDist = isFinished ? oppVictory.dist : oppRender.distance;
        const renderOppX = isFinished ? oppVictory.x : oppRender.x;
        const oppZ = renderOppDist - camDist + carAnchorZ;
        if (oppZ >= Z_NEAR * 0.55 && oppZ <= Z_FAR) {
          const { sy, scale } = projectZ(oppZ);
          const sx = projectWorldX(renderOppX, renderOppDist, scale);
          const selfXRef = selfRender ? (isFinished ? selfVictory.x : selfRender.x) : -renderOppX;
          const dirToOther = renderOppX < selfXRef ? 1 : -1;
          const item = acquireDrawable();
          if (item) {
            item.z = oppZ;
            item.kind = 'car';
            item.sx = sx;
            item.sy = sy;
            item.scale = scale * 1.15;
            item.carRender = oppRender;
            item.carSlot = opponentSlot;
            item.carLabel = oppState.name;
            item.hasPose = hasStartPose || oppVictory.celebrate > 0.05;
            item.poseLook = dirToOther * lookWindow;
            item.poseThumb = opponentSlot === 'P2' ? p2ThumbWave : 0;
            item.poseCelebrate = oppVictory.celebrate;
            item.stuntJumpY = oppStunt.jumpY;
            item.stuntRoll = oppStunt.roll;
            item.stuntSpin = oppStunt.spinPhase;
          }
        }
      }

      // In-place insertion sort back-to-front (zero allocations)
      for (let i = 1; i < drawableCount; i += 1) {
        const cur = DRAWABLE_POOL[i];
        let j = i - 1;
        while (j >= 0 && DRAWABLE_POOL[j].z < cur.z) {
          DRAWABLE_POOL[j + 1] = DRAWABLE_POOL[j];
          j -= 1;
        }
        DRAWABLE_POOL[j + 1] = cur;
      }

      for (let i = 0; i < drawableCount; i += 1) {
        const item = DRAWABLE_POOL[i];
        if (item.kind === 'prop') {
          drawRoadsideProp(ctx, item.trackId, item.side, item.sx, item.sy, item.scale, item.propIdx);
        } else if (item.kind === 'bumper') {
          drawRoadBumper(
            ctx,
            item.cxNear,
            item.syNear,
            item.halfWNear,
            item.cxFar,
            item.syFar,
            item.halfWFar,
            item.scale,
          );
        } else if (item.kind === 'oil') {
          drawOilSlick(ctx, item.sx, item.sy, item.width, item.scale);
        } else if (item.kind === 'startLine') {
          const lineH = Math.max(3, 8 * item.scale);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.fillRect(item.cxNear, item.sy - lineH, item.cxFar - item.cxNear, lineH);
        } else if (item.kind === 'finishArch') {
          const w = item.cxFar - item.cxNear;
          const postH = 110 * item.scale;
          ctx.fillStyle = '#0F172A';
          ctx.fillRect(item.cxNear - 4, item.sy - postH, 8 * Math.max(0.4, item.scale), postH);
          ctx.fillRect(item.cxFar - 4, item.sy - postH, 8 * Math.max(0.4, item.scale), postH);
          const sq = Math.max(4, w / 14);
          for (let c = 0; c < 14; c += 1) {
            ctx.fillStyle = c % 2 === 0 ? '#FFFFFF' : '#0F172A';
            ctx.fillRect(item.cxNear + c * (w / 14), item.sy - postH, w / 14 + 0.5, sq);
          }
        } else if (item.kind === 'car' && item.carRender) {
          drawRearPerspectiveCar(
            ctx,
            item.sx,
            item.sy,
            item.scale,
            item.carRender,
            item.carSlot,
            item.carLabel,
            timeSec,
            item.hasPose
              ? {
                  lookToward: item.poseLook,
                  thumbRaise: item.poseThumb,
                  celebrate: item.poseCelebrate,
                }
              : undefined,
            {
              jumpY: item.stuntJumpY,
              roll: item.stuntRoll,
              spinPhase: item.stuntSpin,
            },
          );
        }
      }

      // 4. Speed Booster Burst Particles (Pooled) & Motion Lines
      if (oppRender && oppRender.isBoostingPad && currentRoom.status === 'RACING') {
        const oppZ = oppRender.distance - camDist + Z_NEAR * 1.45;
        if (oppZ >= Z_NEAR * 0.75 && oppZ <= Z_FAR && Math.random() < 0.35) {
          const { sy, scale } = projectZ(oppZ);
          const sx = projectWorldX(oppRender.x, oppRender.distance, scale);
          spawnBoostParticles(sx, sy - 6 * scale, 1);
        }
      }

      const particles = boostParticlesRef.current;
      for (let i = 0; i < BOOST_PARTICLE_POOL_SIZE; i += 1) {
        const p = particles[i];
        if (!p.active) continue;
        p.life -= dt;
        if (p.life <= 0) {
          p.active = false;
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const alpha = Math.max(0, p.life / p.maxLife);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
        ctx.stroke();
        ctx.restore();
      }

      // Restore world camera banking transform so overlays, confetti & cinema bars stay crisp
      ctx.restore();

      // Short Speed Burst radial motion lines around cockpit edges
      if (boostBurstTimerRef.current > 0 && currentRoom.status === 'RACING') {
        const burstAlpha = Math.min(0.6, boostBurstTimerRef.current * 0.95);
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 0; i < 16; i += 1) {
          const angle = (i / 16) * Math.PI * 2 + ((timeSec * 3.5) % (Math.PI / 8));
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const rInner = Math.min(width, height) * (0.42 + ((i * 7 + Math.floor(timeSec * 24)) % 5) * 0.03);
          const rOuter = rInner + 38 + (i % 3) * 18;
          ctx.strokeStyle =
            i % 2 === 0
              ? `rgba(34, 211, 238, ${burstAlpha})`
              : `rgba(52, 211, 153, ${burstAlpha * 0.9})`;
          ctx.lineWidth = i % 3 === 0 ? 2.5 : 1.6;
          ctx.beginPath();
          ctx.moveTo(width / 2 + cos * rInner, horizonY + sin * rInner * 0.72);
          ctx.lineTo(width / 2 + cos * rOuter, horizonY + sin * rOuter * 0.72);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5. Camera View Overlay: Improved Cockpit, Hood Cam, or Compact Chase HUD (hidden on FINISHED cinema)
      if (selfRender && !isFinished && (!isIntro || introCamBlend < 0.75)) {
        ctx.save();
        if (isIntro) {
          ctx.globalAlpha = Math.max(0, Math.min(1, (0.75 - introCamBlend) / 0.75));
        }
        if (viewMode === 'cockpit') {
          drawDriverCockpit(
            ctx,
            width,
            height,
            selfRender,
            oppRender,
            selfSlot,
            timeSec,
            boostBurstTimerRef.current,
          );
        } else if (viewMode === 'hood') {
          drawHoodCamOverlay(ctx, width, height, selfRender, selfSlot, boostBurstTimerRef.current);
          drawCompactSpeedCluster(ctx, height, selfRender);
        } else {
          drawCompactSpeedCluster(ctx, height, selfRender);
        }
        ctx.restore();
      }

      // Slow-Motion Intro Cinema Letterbox Bars & Thumbs-Up Callout
      if (isIntro && introCamBlend > 0.05) {
        const barH = Math.round(28 * introCamBlend);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
        ctx.fillRect(0, 0, width, barH);
        ctx.fillRect(0, height - barH, width, barH);

        if (p2ThumbWave > 0.45 && currentRoom.players.P2) {
          const msg = `${currentRoom.players.P2.name} 👍 READY`;
          ctx.save();
          ctx.font = '700 12px "JetBrains Mono", monospace';
          const tw = ctx.measureText(msg).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.beginPath();
          ctx.roundRect(width / 2 - tw / 2 - 14, height - barH - 42, tw + 28, 28, 10);
          ctx.fill();
          ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = '#FEF08A';
          ctx.textAlign = 'center';
          ctx.fillText(msg, width / 2, height - barH - 23);
          ctx.restore();
        }
      }

      // Victory Celebration Confetti, Cinema Letterbox Bars & Clean Winner Banner (no comparison stats)
      if (isFinished) {
        for (let i = 0; i < CONFETTI_POOL_SIZE; i += 1) {
          const p = CONFETTI_POOL[i];
          if (!p.active) continue;
          p.vy += 210 * dt;
          p.vx *= Math.exp(-0.8 * dt);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vrot * dt;

          if (p.y > height + 16) {
            if (finishT < 5.5) {
              p.y = -10;
              p.x = width * (0.1 + Math.random() * 0.8);
              p.vy = 70 + Math.random() * 90;
            } else {
              p.active = false;
            }
            continue;
          }

          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
          ctx.restore();
        }

        const barH = Math.round(24 * finishCamBlend);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.94)';
        ctx.fillRect(0, 0, width, barH);
        ctx.fillRect(0, height - barH, width, barH);

        const winnerPlayer = winnerSlot ? currentRoom.players[winnerSlot] : null;
        const titleText = isDrawFinish
          ? 'PHOTO FINISH DRAW!'
          : winnerSlot === selfSlot
            ? 'VICTORY!'
            : `${(winnerPlayer?.name ?? 'CHAMPION').toUpperCase()} WINS!`;
        const subtitleText = `${track.name.toUpperCase()} · ROUND ${currentRoom.round}`;
        const accentColor = isDrawFinish
          ? '#FACC15'
          : winnerSlot === 'P1'
            ? '#60A5FA'
            : '#FB7185';
        drawVictoryBanner(ctx, width, barH, titleText, subtitleText, accentColor, finishT);
      }

      // 6. Bumper 2-Second Stop Alert or Speed Boost Cue (non-overlapping with Rival Behind badge)
      let nextCenterAlertY = 52;
      if (selfRender && currentRoom.status === 'RACING') {
        if (selfRender.stopTimer > 0) {
          ctx.save();
          const msg = `BUMPER HIT · STOPPED ${selfRender.stopTimer.toFixed(1)}s`;
          ctx.font = '700 13px "JetBrains Mono", monospace';
          const tw = ctx.measureText(msg).width;
          ctx.fillStyle = 'rgba(220, 38, 38, 0.92)';
          ctx.beginPath();
          ctx.roundRect(width / 2 - tw / 2 - 14, 52, tw + 28, 30, 10);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.fillText(msg, width / 2, 71);
          ctx.restore();
          nextCenterAlertY = 88;
        } else if (selfRender.isBoostingPad) {
          ctx.save();
          const msg = 'SPEED BOOST!';
          ctx.font = '700 13px "JetBrains Mono", monospace';
          const tw = ctx.measureText(msg).width;
          ctx.fillStyle = 'rgba(16, 185, 129, 0.92)';
          ctx.beginPath();
          ctx.roundRect(width / 2 - tw / 2 - 14, 52, tw + 28, 28, 10);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.fillText(msg, width / 2, 70);
          ctx.restore();
          nextCenterAlertY = 86;
        }
      }

      // 7. Rival Behind Alert (stacks cleanly below Speed Boost / Bumper alert so it never overlaps)
      if (oppRender && oppState && selfRender && currentRoom.status === 'RACING') {
        const distDiff = oppRender.distance - selfRender.distance;
        if (distDiff < -40) {
          const metersBehind = Math.round(Math.abs(distDiff) / 14);
          const badgeText = `${oppState.name} -${metersBehind}m ▼`;
          ctx.save();
          ctx.font = '600 11px "JetBrains Mono", monospace';
          const tw = ctx.measureText(badgeText).width;
          ctx.fillStyle = opponentSlot === 'P1' ? 'rgba(37, 99, 235, 0.9)' : 'rgba(225, 29, 72, 0.9)';
          ctx.beginPath();
          ctx.roundRect(width / 2 - tw / 2 - 10, nextCenterAlertY, tw + 20, 22, 8);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.fillText(badgeText, width / 2, nextCenterAlertY + 15);
          ctx.restore();
        }
      }

      // 8. Sky View Mini-Cam (Top-Left Corner, hidden during Victory Celebration cinema)
      if (!isFinished) {
        const miniW = Math.min(138, Math.max(108, width * 0.17));
        const miniH = Math.min(108, Math.max(84, height * 0.27));
        drawSkyMiniView(
          ctx,
          track,
          selfRender,
          oppRender,
          selfSlot,
          opponentSlot,
          12,
          52,
          miniW,
          miniH,
        );
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={
        fullScreen
          ? 'w-full h-full block bg-slate-900 select-none touch-none'
          : 'w-full h-[380px] sm:h-[460px] lg:h-[520px] block rounded-2xl border border-slate-300 bg-slate-900 select-none touch-none'
      }
    />
  );
}
