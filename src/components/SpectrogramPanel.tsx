'use client';

import React, { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Hand,
  MousePointerClick,
  Waves,
} from 'lucide-react';
import { ZOOM_SPAN_HZ, ZOOM_SPECTRUM_BINS } from '@/lib/sonicsonar/gesture-classifier';
import {
  EngineSourceMode,
  EngineState,
  GestureEvent,
  GestureType,
  TelemetryFrame,
} from '@/lib/sonicsonar/types';

interface SpectrogramPanelProps {
  telemetry: TelemetryFrame | null;
  engineState: EngineState;
  sourceMode: EngineSourceMode;
  recentGestures: GestureEvent[];
  onInjectTestWave: (gesture: GestureType) => void;
  onContinuousSyntheticVelocity: (velMps: number, proximity: number) => void;
}

function dbToColor(db: number): [number, number, number] {
  // Maps [-110 dBFS .. -18 dBFS] to rich RF waterfall palette
  const t = Math.max(0, Math.min(1, (db + 108) / 88));
  if (t < 0.25) {
    const k = t / 0.25;
    return [Math.round(6 + 8 * k), Math.round(10 + 26 * k), Math.round(22 + 58 * k)];
  }
  if (t < 0.55) {
    const k = (t - 0.25) / 0.3;
    return [Math.round(14 * (1 - k)), Math.round(36 + 145 * k), Math.round(80 + 135 * k)];
  }
  if (t < 0.82) {
    const k = (t - 0.55) / 0.27;
    return [Math.round(245 * k), Math.round(181 + 55 * k), Math.round(215 - 125 * k)];
  }
  const k = (t - 0.82) / 0.18;
  return [255, Math.round(236 + 19 * k), Math.round(90 + 165 * k)];
}

const GESTURE_META: Record<
  GestureType,
  { label: string; badge: string; desc: string }
> = {
  PUSH: {
    label: 'PUSH (+Δf)',
    badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    desc: 'Approach impulse',
  },
  PULL: {
    label: 'PULL (-Δf)',
    badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    desc: 'Retreat impulse',
  },
  AIR_TAP: {
    label: 'AIR-TAP',
    badge: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
    desc: 'Mid-air bounce',
  },
  SWIPE_NEXT: {
    label: 'SWIPE NEXT',
    badge: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
    desc: 'Cross-beam pass',
  },
  SWIPE_PREV: {
    label: 'SWIPE PREV',
    badge: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40',
    desc: 'Reverse pass',
  },
  HOLD_TOGGLE: {
    label: 'HOVER HOLD',
    badge: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    desc: 'Sustained hover',
  },
};

export const SpectrogramPanel: React.FC<SpectrogramPanelProps> = ({
  telemetry,
  engineState,
  sourceMode,
  recentGestures,
  onInjectTestWave,
  onContinuousSyntheticVelocity,
}) => {
  const waterfallRef = useRef<HTMLCanvasElement | null>(null);
  const spectrumRef = useRef<HTMLCanvasElement | null>(null);
  const lastDragYRef = useRef<{ y: number; t: number } | null>(null);

  // Draw live Waterfall + Sideband Spectrum
  useEffect(() => {
    if (!telemetry) return;

    // 1. Waterfall Canvas (128 wide x 180 tall)
    const wfCanvas = waterfallRef.current;
    if (wfCanvas) {
      const ctx = wfCanvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const w = wfCanvas.width;
        const h = wfCanvas.height;
        // Shift existing image down by 2px
        const prev = ctx.getImageData(0, 0, w, h - 2);
        ctx.putImageData(prev, 0, 2);

        // Paint top 2 rows from telemetry.spectrumDb
        const rowImg = ctx.createImageData(w, 2);
        const data = rowImg.data;
        const bins = telemetry.spectrumDb;
        for (let x = 0; x < w; x++) {
          const binIdx = Math.min(
            ZOOM_SPECTRUM_BINS - 1,
            Math.floor((x / w) * ZOOM_SPECTRUM_BINS)
          );
          const [r, g, b] = dbToColor(bins[binIdx]);
          for (let row = 0; row < 2; row++) {
            const p = (row * w + x) * 4;
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = 255;
          }
        }
        ctx.putImageData(rowImg, 0, 0);
      }
    }

    // 2. Narrowband Sideband Spectrum + Baseline Canvas
    const spCanvas = spectrumRef.current;
    if (spCanvas) {
      const ctx = spCanvas.getContext('2d');
      if (ctx) {
        const w = spCanvas.width;
        const h = spCanvas.height;
        ctx.clearRect(0, 0, w, h);

        // Background grid
        ctx.strokeStyle = 'rgba(30, 45, 71, 0.55)';
        ctx.lineWidth = 1;
        for (let gy = 0.25; gy < 1; gy += 0.25) {
          ctx.beginPath();
          ctx.moveTo(0, h * gy);
          ctx.lineTo(w, h * gy);
          ctx.stroke();
        }

        // Shaded carrier deadband
        const deadFrac = telemetry.deadbandHz / ZOOM_SPAN_HZ;
        const cx = w * 0.5;
        const deadPx = deadFrac * (w * 0.5);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.09)';
        ctx.fillRect(cx - deadPx, 0, deadPx * 2, h);

        // Center carrier line
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.35)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
        ctx.setLineDash([]);

        const mapY = (db: number) => {
          const norm = Math.max(0, Math.min(1, (db + 112) / 96));
          return h - norm * (h - 8) - 4;
        };

        // Baseline curve (dashed slate)
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
          const x = (i / (ZOOM_SPECTRUM_BINS - 1)) * w;
          const y = mapY(telemetry.baselineDb[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Live spectrum curve (glowing cyan)
        ctx.strokeStyle = '#00E5FF';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
          const x = (i / (ZOOM_SPECTRUM_BINS - 1)) * w;
          const y = mapY(telemetry.spectrumDb[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  }, [telemetry]);

  const carrierKhz = ((telemetry?.carrierHz ?? 19500) / 1000).toFixed(2);
  const vel = telemetry?.radialVelocityMps ?? 0;
  const df = telemetry?.dopplerShiftHz ?? 0;
  const upperScore = telemetry?.upperBandScoreDb ?? 0;
  const lowerScore = telemetry?.lowerBandScoreDb ?? 0;

  return (
    <aside className="w-full lg:w-[350px] xl:w-[375px] shrink-0 border-r border-sonar-border bg-sonar-panel flex flex-col overflow-y-auto">
      {/* Narrowband Spectrum Analyzer */}
      <div className="p-3.5 border-b border-sonar-border">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <Waves className="w-3.5 h-3.5 text-sonar-cyan" />
            Doppler Sideband Spectrum
          </span>
          <span className="text-[10px] font-mono text-slate-400">
            8192-pt BH-FFT · {(telemetry?.binWidthHz ?? 5.86).toFixed(1)} Hz/bin
          </span>
        </div>

        <div className="relative rounded-lg overflow-hidden border border-sonar-border bg-sonar-bg">
          <canvas
            ref={spectrumRef}
            width={340}
            height={108}
            className="w-full h-[108px] block"
          />
          <div className="flex justify-between px-2 py-1 text-[10px] font-mono text-slate-400 bg-sonar-bg/90 border-t border-sonar-border/60">
            <span className="text-amber-400">-600 Hz (Pull)</span>
            <span className="text-cyan-300">{carrierKhz} kHz</span>
            <span className="text-emerald-400">+600 Hz (Push)</span>
          </div>
        </div>

        {/* Waterfall */}
        <div className="mt-2.5 relative rounded-lg overflow-hidden border border-sonar-border bg-sonar-bg">
          <canvas
            ref={waterfallRef}
            width={256}
            height={148}
            className="w-full h-[148px] block"
          />
          {engineState === 'idle' && (
            <div className="absolute inset-0 bg-sonar-bg/80 backdrop-blur-[1px] flex flex-col items-center justify-center text-center p-4">
              <p className="text-xs font-medium text-slate-200">
                Ultrasonic Transceiver Standby
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Click <strong className="text-cyan-300">Start Ultrasonic Engine</strong> above to emit 19.5 kHz CW ultrasound &amp; track hand echoes.
              </p>
            </div>
          )}
          <div className="absolute top-1.5 left-2 text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-950/75 text-slate-300 border border-slate-800">
            STFT WATERFALL (±600 Hz)
          </div>
        </div>

        {/* Sideband Energy Bars */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="p-2 rounded-lg bg-sonar-bg border border-sonar-border">
            <div className="flex justify-between text-[10px] font-mono mb-1">
              <span className="text-amber-400">LOWER E- (PULL)</span>
              <span className="text-slate-200">{lowerScore.toFixed(1)} dB</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-amber-400 transition-all duration-75"
                style={{ width: `${Math.min(100, lowerScore * 4.2)}%` }}
              />
            </div>
          </div>
          <div className="p-2 rounded-lg bg-sonar-bg border border-sonar-border">
            <div className="flex justify-between text-[10px] font-mono mb-1">
              <span className="text-emerald-400">UPPER E+ (PUSH)</span>
              <span className="text-slate-200">{upperScore.toFixed(1)} dB</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-75"
                style={{ width: `${Math.min(100, upperScore * 4.2)}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Live Physics Telemetry */}
      <div className="p-3.5 border-b border-sonar-border grid grid-cols-3 gap-2 text-center">
        <div className="p-2 rounded-lg bg-sonar-bg border border-sonar-border">
          <div className="text-[10px] text-slate-400 uppercase">Doppler Δf</div>
          <div className="text-sm font-mono font-semibold text-cyan-300 mt-0.5">
            {df >= 0 ? `+${df.toFixed(1)}` : df.toFixed(1)} Hz
          </div>
        </div>
        <div className="p-2 rounded-lg bg-sonar-bg border border-sonar-border">
          <div className="text-[10px] text-slate-400 uppercase">Hand Vel</div>
          <div
            className={`text-sm font-mono font-semibold mt-0.5 ${
              vel > 0.08
                ? 'text-emerald-400'
                : vel < -0.08
                ? 'text-amber-400'
                : 'text-slate-200'
            }`}
          >
            {vel >= 0 ? `+${vel.toFixed(2)}` : vel.toFixed(2)} m/s
          </div>
        </div>
        <div className="p-2 rounded-lg bg-sonar-bg border border-sonar-border">
          <div className="text-[10px] text-slate-400 uppercase">DSP Time</div>
          <div className="text-sm font-mono font-semibold text-slate-200 mt-0.5">
            {(telemetry?.processingTimeMs ?? 0).toFixed(2)} ms
          </div>
        </div>
      </div>

      {/* 48 kHz Wave Lab Physical Synthesizer Controls (only shown in test_bench mode) */}
      {sourceMode === 'test_bench' && (
        <div className="p-3.5 border-b border-sonar-border bg-amber-500/5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <Hand className="w-3.5 h-3.5" />
              48 kHz Acoustic Wave Injector
            </span>
            <span className="text-[10px] font-mono text-amber-200/70">
              Real FFT/IIR Math
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mb-2.5">
            Synthesizes 48 kHz ultrasonic PCM echoes (Δf = 2·v·f₀/c + 950 Hz speech clutter) into the live DSP pipeline:
          </p>
          <div className="grid grid-cols-3 gap-1.5 mb-2.5">
            <button
              type="button"
              onClick={() => onInjectTestWave('PUSH')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-emerald-300 flex items-center justify-center gap-1"
            >
              <ArrowUp className="w-3 h-3" /> Push
            </button>
            <button
              type="button"
              onClick={() => onInjectTestWave('PULL')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-amber-300 flex items-center justify-center gap-1"
            >
              <ArrowDown className="w-3 h-3" /> Pull
            </button>
            <button
              type="button"
              onClick={() => onInjectTestWave('AIR_TAP')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-cyan-300 flex items-center justify-center gap-1"
            >
              <MousePointerClick className="w-3 h-3" /> Air-Tap
            </button>
            <button
              type="button"
              onClick={() => onInjectTestWave('SWIPE_PREV')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-fuchsia-300 flex items-center justify-center gap-1"
            >
              <ArrowLeft className="w-3 h-3" /> Swipe L
            </button>
            <button
              type="button"
              onClick={() => onInjectTestWave('SWIPE_NEXT')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-violet-300 flex items-center justify-center gap-1"
            >
              Swipe R <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onInjectTestWave('HOLD_TOGGLE')}
              className="px-2 py-1.5 rounded bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-[11px] font-medium text-sky-300"
            >
              Hover Hold
            </button>
          </div>

          {/* Drag virtual hand pad for continuous radial Doppler shift */}
          <div
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              lastDragYRef.current = { y: e.clientY, t: performance.now() };
            }}
            onPointerMove={(e) => {
              if (!lastDragYRef.current) return;
              const now = performance.now();
              const dt = Math.max(8, now - lastDragYRef.current.t) / 1000;
              const dy = lastDragYRef.current.y - e.clientY; // drag up = approach (+v)
              const velMps = Math.max(-2.2, Math.min(2.2, (dy / 160) / dt * 0.35));
              onContinuousSyntheticVelocity(velMps, 0.85);
              lastDragYRef.current = { y: e.clientY, t: now };
            }}
            onPointerUp={() => {
              lastDragYRef.current = null;
              onContinuousSyntheticVelocity(0, 0);
            }}
            onPointerCancel={() => {
              lastDragYRef.current = null;
              onContinuousSyntheticVelocity(0, 0);
            }}
            className="h-14 rounded-lg border border-dashed border-amber-400/40 bg-sonar-bg/80 flex items-center justify-center text-[11px] text-amber-200/80 cursor-ns-resize select-none"
          >
            Drag Up / Down Here to Modulate Physical Hand Velocity (m/s)
          </div>
        </div>
      )}

      {/* Detected Gesture Stream */}
      <div className="p-3.5 flex-1 flex flex-col min-h-[170px]">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Classified Doppler Events
          </span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sonar-bg text-slate-400 border border-sonar-border">
            {telemetry?.activeState ?? 'IDLE'}
          </span>
        </div>

        {recentGestures.length === 0 ? (
          <div className="flex-1 rounded-lg border border-sonar-border/60 bg-sonar-bg/50 p-3 flex flex-col justify-center text-center text-[11px] text-slate-400">
            <p>Move your hand 8–35 cm in front of your speaker &amp; mic:</p>
            <p className="mt-1 text-slate-300 font-mono text-[10px]">
              Push · Pull · Quick Air-Tap · Cross-Swipe
            </p>
          </div>
        ) : (
          <div className="space-y-1.5 overflow-y-auto max-h-[220px] pr-0.5">
            {recentGestures.map((g) => {
              const meta = GESTURE_META[g.type];
              return (
                <div
                  key={g.id}
                  className="px-2.5 py-1.5 rounded-lg bg-sonar-bg border border-sonar-border flex items-center justify-between text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${meta.badge}`}
                    >
                      {meta.label}
                    </span>
                    <span className="text-[11px] text-slate-400 hidden sm:inline">
                      {meta.desc}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-300">
                    {g.dopplerShiftHz >= 0 ? '+' : ''}
                    {g.dopplerShiftHz.toFixed(0)} Hz · {(g.confidence * 100).toFixed(0)}%
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
