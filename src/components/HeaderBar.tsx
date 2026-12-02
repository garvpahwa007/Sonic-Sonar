'use client';

import React from 'react';
import {
  Activity,
  AudioWaveform,
  Cpu,
  Play,
  Radio,
  ShieldCheck,
  Sliders,
  Square,
  Terminal,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  EngineConfig,
  EngineSourceMode,
  EngineState,
  HardwareDiagnostics,
} from '@/lib/sonicsonar/types';

interface HeaderBarProps {
  engineState: EngineState;
  sourceMode: EngineSourceMode;
  config: EngineConfig;
  diagnostics: HardwareDiagnostics | null;
  snrDb: number;
  onStartHardware: () => void;
  onStartPythonDaemon: () => void;
  onStartTestBench: () => void;
  onStop: () => void;
  onRunSweep: () => void;
  onCalibrate: () => void;
  onPlayTestPing: () => void;
  onOpenSettings: () => void;
  onOpenDaemonDrawer: () => void;
  devOverlayOpen: boolean;
  onToggleDevOverlay: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  engineState,
  sourceMode,
  config,
  snrDb,
  onStartHardware,
  onStartPythonDaemon,
  onStartTestBench,
  onStop,
  onRunSweep,
  onCalibrate,
  onPlayTestPing,
  onOpenSettings,
  onOpenDaemonDrawer,
  devOverlayOpen,
  onToggleDevOverlay,
}) => {
  const isActive =
    engineState === 'running' ||
    engineState === 'calibrating' ||
    engineState === 'sweeping';

  const handlePrimaryToggle = () => {
    if (isActive || engineState === 'initializing') {
      onStop();
    } else if (sourceMode === 'python_daemon') {
      onStartPythonDaemon();
    } else if (sourceMode === 'test_bench') {
      onStartTestBench();
    } else {
      onStartHardware();
    }
  };

  return (
    <header className="border-b border-sonar-border bg-sonar-panel/95 backdrop-blur px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
      {/* Brand & Status */}
      <div className="flex items-center gap-3">
        <div className="relative flex items-center justify-center w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-400/30 text-sonar-cyan">
          <Radio className="w-5 h-5" />
          {isActive && (
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
          )}
          {isActive && (
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400" />
          )}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-bold tracking-wider uppercase text-slate-100">
              SonicSonar
            </h1>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              {(config.carrierHz / 1000).toFixed(1)} kHz CW DOPPLER
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />0 Cameras · Audio-Only
            </span>
            <span className="text-slate-600">|</span>
            <span className="font-mono">
              {engineState === 'running'
                ? `ONLINE · SNR ${snrDb.toFixed(1)} dB`
                : engineState === 'calibrating'
                ? 'CALIBRATING NOISE FLOOR...'
                : engineState === 'sweeping'
                ? 'SWEEPING 17.5–20.5 kHz...'
                : engineState === 'initializing'
                ? 'INITIALIZING AUDIO I/O...'
                : 'STANDBY'}
            </span>
          </div>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center bg-sonar-bg p-1 rounded-lg border border-sonar-border text-xs">
        <button
          type="button"
          onClick={() => {
            if (isActive) onStartHardware();
            else onStartHardware();
          }}
          className={`px-2.5 py-1.5 rounded-md font-medium transition flex items-center gap-1.5 ${
            sourceMode === 'hardware'
              ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
          title="Emit 19.5 kHz ultrasonic sine from laptop speaker & decode hand echoes via microphone"
        >
          <AudioWaveform className="w-3.5 h-3.5" />
          Live Mic + Speaker
        </button>
        <button
          type="button"
          onClick={onStartPythonDaemon}
          className={`px-2.5 py-1.5 rounded-md font-medium transition flex items-center gap-1.5 ${
            sourceMode === 'python_daemon'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
          title="Connect to local Python SciPy/sounddevice <10ms OS controller daemon"
        >
          <Terminal className="w-3.5 h-3.5" />
          Python OS Daemon
        </button>
        <button
          type="button"
          onClick={onStartTestBench}
          className={`px-2.5 py-1.5 rounded-md font-medium transition flex items-center gap-1.5 ${
            sourceMode === 'test_bench'
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
          title="Real 48 kHz synthetic PCM wave channel feeding the exact Butterworth + 8192-pt FFT pipeline"
        >
          <Cpu className="w-3.5 h-3.5" />
          48 kHz Wave Lab
        </button>
      </div>

      {/* Controls */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={handlePrimaryToggle}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold tracking-wide transition flex items-center gap-1.5 shadow-sm ${
            isActive
              ? 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40'
              : 'bg-cyan-400 hover:bg-cyan-300 text-slate-950'
          }`}
        >
          {isActive ? (
            <>
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Sonar
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              Start Ultrasonic Engine
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onRunSweep}
          disabled={engineState === 'sweeping'}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-slate-200 border border-sonar-border transition flex items-center gap-1 disabled:opacity-50"
          title="Sweep 17.5–20.5 kHz to lock onto peak speaker/mic frequency"
        >
          <Zap className="w-3.5 h-3.5 text-amber-400" />
          Auto-Sweep
        </button>

        <button
          type="button"
          onClick={onCalibrate}
          disabled={!isActive || engineState === 'calibrating'}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-slate-200 border border-sonar-border transition flex items-center gap-1 disabled:opacity-40"
          title="Hold hand still for 1.4s to calibrate stationary carrier skirt & room noise floor"
        >
          <Activity className="w-3.5 h-3.5 text-emerald-400" />
          Calibrate
        </button>

        <button
          type="button"
          onClick={onPlayTestPing}
          className="p-1.5 rounded-lg text-slate-300 hover:text-white bg-sonar-surface hover:bg-slate-800 border border-sonar-border transition"
          title="Play audible 880 Hz speaker check chime"
        >
          <Volume2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-slate-200 border border-sonar-border transition flex items-center gap-1"
        >
          <Sliders className="w-3.5 h-3.5 text-cyan-400" />
          Tuning
        </button>

        <button
          type="button"
          onClick={onOpenDaemonDrawer}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-slate-200 border border-sonar-border transition"
        >
          OS Daemon & SDK
        </button>

        <button
          type="button"
          onClick={onToggleDevOverlay}
          className={`px-2 py-1.5 rounded-lg text-[11px] font-mono border transition ${
            devOverlayOpen
              ? 'bg-cyan-500/20 text-cyan-300 border-cyan-400/50'
              : 'bg-sonar-surface text-slate-400 border-sonar-border hover:text-slate-200'
          }`}
          title="Toggle live DSP telemetry & biquad matrix (Ctrl+Shift+D)"
        >
          DEV
        </button>
      </div>
    </header>
  );
};
