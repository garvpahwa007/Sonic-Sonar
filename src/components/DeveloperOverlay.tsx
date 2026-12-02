'use client';

import React from 'react';
import { Cpu, X } from 'lucide-react';
import { SPEED_OF_SOUND_MPS } from '@/lib/sonicsonar/dsp-math';
import {
  BiquadCoeffs,
  HardwareDiagnostics,
  TelemetryFrame,
} from '@/lib/sonicsonar/types';

interface DeveloperOverlayProps {
  open: boolean;
  onClose: () => void;
  telemetry: TelemetryFrame | null;
  diagnostics: HardwareDiagnostics | null;
  coeffs: BiquadCoeffs[];
}

export const DeveloperOverlay: React.FC<DeveloperOverlayProps> = ({
  open,
  onClose,
  telemetry,
  diagnostics,
  coeffs,
}) => {
  if (!open) return null;

  return (
    <div className="fixed bottom-3 right-3 z-40 w-[95vw] max-w-lg rounded-xl border border-cyan-500/40 bg-[#050912]/95 backdrop-blur-md shadow-2xl p-4 font-mono text-[11px] text-slate-200">
      <div className="flex items-center justify-between border-b border-sonar-border pb-2 mb-2.5">
        <span className="text-cyan-300 font-bold flex items-center gap-1.5">
          <Cpu className="w-3.5 h-3.5" />
          SONICSONAR DSP TELEMETRY INSPECTOR (Ctrl+Shift+D)
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-white"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2 mb-2.5">
        <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
          <div className="text-slate-400">Doppler Physics Law</div>
          <div className="text-emerald-300 mt-0.5">
            v = Δf·c / (2·f₀) ={' '}
            {telemetry
              ? `${telemetry.dopplerShiftHz.toFixed(1)}×${SPEED_OF_SOUND_MPS} / ${(
                  2 * telemetry.carrierHz
                ).toFixed(0)}`
              : '0'}{' '}
            = {(telemetry?.radialVelocityMps ?? 0).toFixed(3)} m/s
          </div>
        </div>
        <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
          <div className="text-slate-400">Carrier / Floor / SNR</div>
          <div className="text-cyan-300 mt-0.5">
            {(telemetry?.carrierPeakDb ?? -100).toFixed(1)} dB /{' '}
            {(telemetry?.noiseFloorDb ?? -105).toFixed(1)} dB /{' '}
            {(telemetry?.snrDb ?? 0).toFixed(1)} dB
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 mb-2.5 text-[10px]">
        <div className="p-1.5 rounded bg-sonar-panel border border-sonar-border">
          Frame #{telemetry?.frameIndex ?? 0}
        </div>
        <div className="p-1.5 rounded bg-sonar-panel border border-sonar-border">
          Deadband: ±{(telemetry?.deadbandHz ?? 26).toFixed(1)} Hz
        </div>
        <div className="p-1.5 rounded bg-sonar-panel border border-sonar-border">
          Stereo Asym: {(telemetry?.stereoAsymmetry ?? 0).toFixed(3)}
        </div>
      </div>

      <div className="text-[10px] text-slate-400 mb-1">
        4th-Order Butterworth Biquad Cascade Coefficients (fs ={' '}
        {diagnostics?.sampleRate ?? 48000} Hz):
      </div>
      <div className="overflow-x-auto rounded border border-sonar-border bg-[#03060C] p-2 text-[10px] space-y-1">
        {coeffs.map((c) => (
          <div key={c.label} className="flex justify-between gap-2">
            <span className="text-cyan-400">{c.label}</span>
            <span className="text-slate-300">
              b=[{c.b0.toFixed(4)}, {c.b1.toFixed(4)}, {c.b2.toFixed(4)}] a=[1,{' '}
              {c.a1.toFixed(4)}, {c.a2.toFixed(4)}]
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};
