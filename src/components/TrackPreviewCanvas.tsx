import { useEffect, useRef } from 'react';
import { getRoadCenterOffset, TRACKS } from '../shared/tracks.ts';
import type { TrackId } from '../types/game.ts';
import {
  drawMapBackdrop,
  drawRoadsideProp,
  renderRoadSurface,
} from './RaceCanvas.tsx';

interface TrackPreviewCanvasProps {
  trackId: TrackId;
  animated?: boolean;
  className?: string;
}

export function TrackPreviewCanvas({
  trackId,
  animated = false,
  className = 'w-full h-full block',
}: TrackPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const track = TRACKS[trackId];
    let width = canvas.clientWidth || 320;
    let height = canvas.clientHeight || 200;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;
    const startTime = performance.now();

    const drawFrame = (now: number) => {
      const timeSec = (now - startTime) / 1000;
      const camDist = animated ? (timeSec * 190) % 2400 : 120;
      const roadCenterAtSelf = getRoadCenterOffset(track, camDist);

      const horizonY = height * 0.4;
      const groundH = height - horizonY;
      const Z_NEAR = 115;
      const Z_FAR = 1550;
      const roadScreenScaleX = (width * 0.36) / 172;

      ctx.save();
      ctx.scale(dpr, dpr);

      drawMapBackdrop(ctx, width, horizonY, track, roadCenterAtSelf, timeSec);

      const { projectZ, projectWorldX } = renderRoadSurface(
        ctx,
        width,
        horizonY,
        groundH,
        track,
        camDist,
        roadCenterAtSelf,
        roadCenterAtSelf,
        Z_NEAR,
        Z_FAR,
        roadScreenScaleX,
      );

      interface DepthDrawable {
        z: number;
        draw: () => void;
      }
      const drawables: DepthDrawable[] = [];

      const PROP_SPACING = 260;
      const firstPropDist = Math.ceil((camDist + Z_NEAR) / PROP_SPACING) * PROP_SPACING;
      for (let d = firstPropDist; d < camDist + Z_FAR; d += PROP_SPACING) {
        const z = d - camDist;
        const { sy, scale } = projectZ(z);
        if (scale < 0.04) continue;
        const rc = getRoadCenterOffset(track, d);
        const propIdx = Math.round(d / PROP_SPACING);
        for (const side of [-1, 1]) {
          const offsetFromEdge = track.id === 'coastal' && side === 1 ? 56 : 88;
          const worldX = rc + side * (track.roadHalfWidth + offsetFromEdge);
          const sx = projectWorldX(worldX, d, scale);
          if (sx < -110 * scale || sx > width + 110 * scale) continue;
          drawables.push({
            z,
            draw: () => drawRoadsideProp(ctx, track.id, side, sx, sy, scale * 1.12, propIdx),
          });
        }
      }

      drawables.sort((a, b) => b.z - a.z);
      for (const item of drawables) {
        item.draw();
      }

      ctx.restore();
      if (animated) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    const updateSize = () => {
      if (!canvas) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth || 320;
      height = canvas.clientHeight || 200;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      if (!animated) {
        drawFrame(performance.now());
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(canvas);

    if (animated) {
      rafId = requestAnimationFrame(drawFrame);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [trackId, animated]);

  return <canvas ref={canvasRef} className={className} />;
}
