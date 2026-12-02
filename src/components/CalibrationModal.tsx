'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Mic,
  RefreshCw,
  Sliders,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { SonicSonarEngine } from '@/lib/sonicsonar/audio-engine';
import {
  EngineConfig,
  EngineState,
  FrequencySweepPoint,
  HardwareDiagnostics,
} from '@/lib/sonicsonar/types';

interface CalibrationModalProps {
  open: boolean;
  onClose: () => void;
  config: EngineConfig;
  engineState: EngineState;
  diagnostics: HardwareDiagnostics | null;
  sweepResults: FrequencySweepPoint[];
  onUpdateConfig: (partial: Partial<EngineConfig>) => void;
  onRunSweep: () => void;
  onCalibrateFloor: () => void;
  onPlayTestPing: () => void;
}

export const CalibrationModal: React.FC<CalibrationModalProps> = ({
  open,
  onClose,
  config,
  engineState,
  diagnostics,
  sweepResults,
  onUpdateConfig,
  onRunSweep,
  onCalibrateFloor,
  onPlayTestPing,
}) => {
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    if (!open) return;
    SonicSonarEngine.listMicrophones().then(setMics);
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-sonar-border bg-sonar-panel shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-sonar-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-sonar-cyan" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
              Hardware Diagnostics &amp; Ultrasonic Calibration
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-sonar-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {/* Hardware Diagnostics Card */}
          <div className="p-3.5 rounded-xl bg-sonar-bg border border-sonar-border space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5 text-cyan-400" />
                Active Audio Stream Diagnostics
              </span>
              {diagnostics?.ultrasonicCapable ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-mono text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Ultrasonic Ready
                </span>
              ) : (
                <span className="text-slate-400 font-mono text-[11px]">
                  Start engine to inspect stream
                </span>
              )}
            </div>

            {diagnostics && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-[11px]">
                <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
                  <div className="text-slate-400">Sample Rate</div>
                  <div className="text-slate-100 font-semibold">
                    {diagnostics.sampleRate} Hz
                  </div>
                </div>
                <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
                  <div className="text-slate-400">Nyquist Limit</div>
                  <div className="text-cyan-300 font-semibold">
                    {diagnostics.nyquistHz} Hz
                  </div>
                </div>
                <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
                  <div className="text-slate-400">Echo Cancel</div>
                  <div className="text-emerald-300 font-semibold">
                    {diagnostics.echoCancellation === false
                      ? 'DISABLED (RAW)'
                      : diagnostics.echoCancellation === true
                      ? 'ACTIVE'
                      : 'N/A'}
                  </div>
                </div>
                <div className="p-2 rounded bg-sonar-panel border border-sonar-border">
                  <div className="text-slate-400">Video Tracks</div>
                  <div className="text-emerald-400 font-semibold">0 (Camera Off)</div>
                </div>
              </div>
            )}

            {diagnostics?.warningMessage && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{diagnostics.warningMessage}</span>
              </div>
            )}

            {/* Mic selector + Speaker Chime */}
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <select
                value={config.selectedMicDeviceId}
                onChange={(e) =>
                  onUpdateConfig({ selectedMicDeviceId: e.target.value })
                }
                className="flex-1 min-w-[200px] bg-sonar-panel border border-sonar-border rounded-lg px-2.5 py-1.5 text-slate-200"
              >
                <option value="">System Default Microphone (Built-in Recommended)</option>
                {mics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label || `Microphone (${m.deviceId.slice(0, 8)})`}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={onPlayTestPing}
                className="px-3 py-1.5 rounded-lg bg-sonar-surface hover:bg-slate-800 border border-sonar-border text-slate-200 flex items-center gap-1.5"
              >
                <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
                Audible Speaker Check
              </button>
            </div>
          </div>

          {/* Multi-Frequency Ultrasonic Sweep */}
          <div className="p-3.5 rounded-xl bg-sonar-bg border border-sonar-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-200">
                  Adaptive Multi-Frequency Carrier Sweep (17.5 – 20.5 kHz)
                </div>
                <div className="text-[11px] text-slate-400">
                  Tests your laptop speaker &amp; microphone response curve to lock onto maximum ultrasonic SNR.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onRunSweep}
                  disabled={engineState === 'sweeping'}
                  className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" />
                  {engineState === 'sweeping' ? 'Sweeping...' : 'Run Sweep'}
                </button>
                <button
                  type="button"
                  onClick={onCalibrateFloor}
                  disabled={engineState !== 'running'}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-semibold flex items-center gap-1.5 disabled:opacity-40"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  1.4s Noise Floor
                </button>
              </div>
            </div>

            {sweepResults.length > 0 && (
              <div className="grid grid-cols-7 gap-1.5 pt-2">
                {sweepResults.map((pt) => (
                  <button
                    key={pt.frequencyHz}
                    type="button"
                    onClick={() => onUpdateConfig({ carrierHz: pt.frequencyHz })}
                    className={`p-2 rounded-lg border text-center transition ${
                      config.carrierHz === pt.frequencyHz
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                        : 'bg-sonar-panel border-sonar-border text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="h-14 flex items-end justify-center mb-1">
                      <div
                        className={`w-4 rounded-t ${
                          pt.recommended ? 'bg-emerald-400' : 'bg-cyan-400/70'
                        }`}
                        style={{
                          height: `${Math.max(10, Math.min(100, pt.snrDb * 1.35))}%`,
                        }}
                      />
                    </div>
                    <div className="font-mono text-[10px] font-semibold">
                      {(pt.frequencyHz / 1000).toFixed(1)}k
                    </div>
                    <div className="font-mono text-[9px] text-slate-400">
                      {pt.snrDb.toFixed(0)} dB
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* DSP Parameter Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="p-3 rounded-xl bg-sonar-bg border border-sonar-border flex flex-col gap-1.5">
              <div className="flex justify-between font-mono">
                <span className="text-slate-300">Carrier Frequency</span>
                <span className="text-cyan-300">{config.carrierHz} Hz</span>
              </div>
              <input
                type="range"
                min={17000}
                max={21000}
                step={250}
                value={config.carrierHz}
                onChange={(e) =>
                  onUpdateConfig({ carrierHz: Number(e.target.value) })
                }
                className="accent-cyan-400"
              />
              <span className="text-[10px] text-slate-500">
                19.0–20.0 kHz is inaudible to adults while strong on laptop speakers.
              </span>
            </label>

            <label className="p-3 rounded-xl bg-sonar-bg border border-sonar-border flex flex-col gap-1.5">
              <div className="flex justify-between font-mono">
                <span className="text-slate-300">Speaker Ultrasonic Gain</span>
                <span className="text-cyan-300">
                  {Math.round(config.outputGain * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={0.95}
                step={0.05}
                value={config.outputGain}
                onChange={(e) =>
                  onUpdateConfig({ outputGain: Number(e.target.value) })
                }
                className="accent-cyan-400"
              />
              <span className="text-[10px] text-slate-500">
                Keep system speaker volume around 60–80% for optimal echo range.
              </span>
            </label>

            <label className="p-3 rounded-xl bg-sonar-bg border border-sonar-border flex flex-col gap-1.5">
              <div className="flex justify-between font-mono">
                <span className="text-slate-300">Detection Sensitivity</span>
                <span className="text-emerald-300">
                  {config.sensitivity.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.4}
                max={2.0}
                step={0.05}
                value={config.sensitivity}
                onChange={(e) =>
                  onUpdateConfig({ sensitivity: Number(e.target.value) })
                }
                className="accent-emerald-400"
              />
              <span className="text-[10px] text-slate-500">
                Raise for subtle finger motions; lower in reflective environments.
              </span>
            </label>

            <label className="p-3 rounded-xl bg-sonar-bg border border-sonar-border flex flex-col gap-1.5">
              <div className="flex justify-between font-mono">
                <span className="text-slate-300">Recoil Suppression Window</span>
                <span className="text-amber-300">{config.recoilGuardMs} ms</span>
              </div>
              <input
                type="range"
                min={180}
                max={650}
                step={20}
                value={config.recoilGuardMs}
                onChange={(e) =>
                  onUpdateConfig({ recoilGuardMs: Number(e.target.value) })
                }
                className="accent-amber-400"
              />
              <span className="text-[10px] text-slate-500">
                Blocks weaker opposite return strokes when relaxing hand after Push/Pull.
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={config.enableAirTap}
                onChange={(e) => onUpdateConfig({ enableAirTap: e.target.checked })}
                className="accent-cyan-400 rounded"
              />
              Enable Mid-Air Tap Bounce Detection (AIR_TAP)
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={config.continuousControl}
                onChange={(e) =>
                  onUpdateConfig({ continuousControl: e.target.checked })
                }
                className="accent-cyan-400 rounded"
              />
              Enable Continuous Proportional Velocity Scrubbing
            </label>
          </div>
        </div>
      </div>
    </div>
  );
};
