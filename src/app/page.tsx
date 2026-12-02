'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Box,
  FileText,
  HeartPulse,
  RadioTower,
  SlidersHorizontal,
} from 'lucide-react';
import { CalibrationModal } from '@/components/CalibrationModal';
import { DaemonSdkDrawer } from '@/components/DaemonSdkDrawer';
import { DeveloperOverlay } from '@/components/DeveloperOverlay';
import { HeaderBar } from '@/components/HeaderBar';
import { SpectrogramPanel } from '@/components/SpectrogramPanel';
import { CadInspectorWorkspace } from '@/components/workspaces/CadInspectorWorkspace';
import { DocumentDeckWorkspace } from '@/components/workspaces/DocumentDeckWorkspace';
import { MedicalVolumeWorkspace } from '@/components/workspaces/MedicalVolumeWorkspace';
import { TeleprompterActionWorkspace } from '@/components/workspaces/TeleprompterActionWorkspace';
import {
  DEFAULT_ENGINE_CONFIG,
  SonicSonarEngine,
} from '@/lib/sonicsonar/audio-engine';
import {
  EngineConfig,
  EngineSourceMode,
  EngineState,
  FrequencySweepPoint,
  GestureEvent,
  GestureType,
  HardwareDiagnostics,
  TelemetryFrame,
  WorkspaceId,
} from '@/lib/sonicsonar/types';

export default function SonicSonarApp() {
  const engineRef = useRef<SonicSonarEngine | null>(null);

  const [engineState, setEngineState] = useState<EngineState>('idle');
  const [sourceMode, setSourceMode] = useState<EngineSourceMode>('hardware');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [config, setConfig] = useState<EngineConfig>(DEFAULT_ENGINE_CONFIG);
  const [telemetry, setTelemetry] = useState<TelemetryFrame | null>(null);
  const [diagnostics, setDiagnostics] = useState<HardwareDiagnostics | null>(null);
  const [sweepResults, setSweepResults] = useState<FrequencySweepPoint[]>([]);

  const [recentGestures, setRecentGestures] = useState<GestureEvent[]>([]);
  const [latestGesture, setLatestGesture] = useState<GestureEvent | null>(null);
  const [hudFlash, setHudFlash] = useState<GestureEvent | null>(null);

  const [workspace, setWorkspace] = useState<WorkspaceId>('medical');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [daemonOpen, setDaemonOpen] = useState<boolean>(false);
  const [devOverlayOpen, setDevOverlayOpen] = useState<boolean>(false);

  // Initialize engine instance & subscriptions
  useEffect(() => {
    const engine = new SonicSonarEngine();
    engineRef.current = engine;

    const unsubState = engine.onStateChange((st, err) => {
      setEngineState(st);
      setSourceMode(engine.getSourceMode());
      setErrorMsg(err);
      setDiagnostics(engine.getDiagnostics());
      setConfig(engine.getConfig());
    });

    const unsubTelemetry = engine.onTelemetry((frame) => {
      setTelemetry(frame);
    });

    const unsubGesture = engine.onGesture((g) => {
      setLatestGesture(g);
      setHudFlash(g);
      setRecentGestures((prev) => [g, ...prev.slice(0, 24)]);
    });

    return () => {
      unsubState();
      unsubTelemetry();
      unsubGesture();
      engine.stop();
    };
  }, []);

  // Auto-clear HUD toast after 1.1s
  useEffect(() => {
    if (!hudFlash) return;
    const t = setTimeout(() => setHudFlash(null), 1100);
    return () => clearTimeout(t);
  }, [hudFlash]);

  // Global shortcut: Ctrl+Shift+D toggles live DSP Developer Inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDevOverlayOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleUpdateConfig = useCallback((partial: Partial<EngineConfig>) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.updateConfig(partial);
    setConfig(eng.getConfig());
  }, []);

  const handleStartHardware = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    await eng.startHardware();
    setDiagnostics(eng.getDiagnostics());
  }, []);

  const handleStartPythonDaemon = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    await eng.startPythonDaemon();
    setDiagnostics(eng.getDiagnostics());
  }, []);

  const handleStartTestBench = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    await eng.startTestBench();
    setDiagnostics(eng.getDiagnostics());
  }, []);

  const handleStop = useCallback(async () => {
    await engineRef.current?.stop();
  }, []);

  const handleRunSweep = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    const pts = await eng.runFrequencySweep();
    setSweepResults(pts);
    setConfig(eng.getConfig());
  }, []);

  const handleCalibrate = useCallback(async () => {
    await engineRef.current?.calibrateNoiseFloor(1400);
  }, []);

  const handlePlayTestPing = useCallback(() => {
    engineRef.current?.playAudibleTestPing();
  }, []);

  const handleInjectWave = useCallback(
    async (g: GestureType) => {
      const eng = engineRef.current;
      if (!eng) return;
      if (eng.getState() !== 'running' || eng.getSourceMode() !== 'test_bench') {
        await eng.startTestBench();
      }
      eng.injectPhysicalHandWave(g);
    },
    []
  );

  const handleContinuousSynthVel = useCallback((vel: number, prox: number) => {
    engineRef.current?.setSyntheticHandVelocity(vel, prox);
  }, []);

  const WORKSPACE_TABS: Array<{
    id: WorkspaceId;
    label: string;
    icon: React.ReactNode;
    tag: string;
  }> = [
    {
      id: 'medical',
      label: 'Sterile OR Medical Imaging',
      icon: <HeartPulse className="w-4 h-4" />,
      tag: '3D MRI + Scan Stack',
    },
    {
      id: 'cad',
      label: '3D CAD & Mesh Inspector',
      icon: <Box className="w-4 h-4" />,
      tag: '.STL / .OBJ Loader',
    },
    {
      id: 'deck',
      label: 'Touchless Deck & PDF Reader',
      icon: <FileText className="w-4 h-4" />,
      tag: 'PDF / .MD / Slides',
    },
    {
      id: 'teleprompter',
      label: 'Teleprompter, Media & Webhooks',
      icon: <SlidersHorizontal className="w-4 h-4" />,
      tag: 'Script + Automation',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-sonar-bg">
      <HeaderBar
        engineState={engineState}
        sourceMode={sourceMode}
        config={config}
        diagnostics={diagnostics}
        snrDb={telemetry?.snrDb ?? 0}
        onStartHardware={handleStartHardware}
        onStartPythonDaemon={handleStartPythonDaemon}
        onStartTestBench={handleStartTestBench}
        onStop={handleStop}
        onRunSweep={handleRunSweep}
        onCalibrate={handleCalibrate}
        onPlayTestPing={handlePlayTestPing}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenDaemonDrawer={() => setDaemonOpen(true)}
        devOverlayOpen={devOverlayOpen}
        onToggleDevOverlay={() => setDevOverlayOpen((o) => !o)}
      />

      {/* Error or Hardware Diagnostic Banner */}
      {errorMsg && (
        <div className="bg-rose-500/10 border-b border-rose-500/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleStartTestBench}
              className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 font-medium"
            >
              Launch 48 kHz Wave Lab
            </button>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="px-2 py-1 text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Studio Body */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        {/* Left: Live Acoustic Spectrogram & Telemetry Sidebar */}
        <SpectrogramPanel
          telemetry={telemetry}
          engineState={engineState}
          sourceMode={sourceMode}
          recentGestures={recentGestures}
          onInjectTestWave={handleInjectWave}
          onContinuousSyntheticVelocity={handleContinuousSynthVel}
        />

        {/* Right: Multi-Application Functional Touchless Workspace */}
        <main className="flex-1 flex flex-col p-3.5 sm:p-4 gap-3.5 min-w-0 relative">
          {/* Workspace Switcher Bar */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-2">
            {WORKSPACE_TABS.map((tab) => {
              const active = workspace === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWorkspace(tab.id)}
                  className={`p-2.5 rounded-xl border text-left transition flex items-center gap-2.5 ${
                    active
                      ? 'bg-cyan-500/15 border-cyan-400/50 text-slate-100 shadow-[0_0_25px_rgba(0,229,255,0.08)]'
                      : 'bg-sonar-panel border-sonar-border text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <div
                    className={`p-2 rounded-lg ${
                      active
                        ? 'bg-cyan-400/20 text-cyan-300'
                        : 'bg-sonar-bg text-slate-400'
                    }`}
                  >
                    {tab.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{tab.label}</div>
                    <div className="text-[10px] font-mono text-slate-400 truncate">
                      {tab.tag}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Workspace Canvas */}
          <div className="flex-1 min-h-0">
            {workspace === 'medical' && (
              <MedicalVolumeWorkspace
                latestGesture={latestGesture}
                radialVelocityMps={telemetry?.radialVelocityMps ?? 0}
                continuousControl={config.continuousControl}
              />
            )}
            {workspace === 'cad' && (
              <CadInspectorWorkspace
                latestGesture={latestGesture}
                radialVelocityMps={telemetry?.radialVelocityMps ?? 0}
                continuousControl={config.continuousControl}
              />
            )}
            {workspace === 'deck' && (
              <DocumentDeckWorkspace
                latestGesture={latestGesture}
                radialVelocityMps={telemetry?.radialVelocityMps ?? 0}
                continuousControl={config.continuousControl}
              />
            )}
            {workspace === 'teleprompter' && (
              <TeleprompterActionWorkspace
                latestGesture={latestGesture}
                radialVelocityMps={telemetry?.radialVelocityMps ?? 0}
                continuousControl={config.continuousControl}
              />
            )}
          </div>

          {/* Floating Real-Time Gesture HUD Toast */}
          {hudFlash && (
            <div className="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full bg-slate-950/90 border border-cyan-400/60 shadow-[0_0_30px_rgba(0,229,255,0.25)] flex items-center gap-2.5">
              <RadioTower className="w-4 h-4 text-cyan-400 animate-pulse" />
              <span className="text-xs font-bold tracking-wider text-cyan-200 font-mono">
                {hudFlash.type}
              </span>
              <span className="text-[11px] font-mono text-slate-300">
                {hudFlash.dopplerShiftHz >= 0 ? '+' : ''}
                {hudFlash.dopplerShiftHz.toFixed(0)} Hz ({hudFlash.peakVelocityMps >= 0 ? '+' : ''}
                {hudFlash.peakVelocityMps.toFixed(2)} m/s)
              </span>
            </div>
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <CalibrationModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={config}
        engineState={engineState}
        diagnostics={diagnostics}
        sweepResults={sweepResults}
        onUpdateConfig={handleUpdateConfig}
        onRunSweep={handleRunSweep}
        onCalibrateFloor={handleCalibrate}
        onPlayTestPing={handlePlayTestPing}
      />

      <DaemonSdkDrawer
        open={daemonOpen}
        onClose={() => setDaemonOpen(false)}
        config={config}
        onUpdateConfig={handleUpdateConfig}
        onConnectPython={handleStartPythonDaemon}
      />

      <DeveloperOverlay
        open={devOverlayOpen}
        onClose={() => setDevOverlayOpen(false)}
        telemetry={telemetry}
        diagnostics={diagnostics}
        coeffs={engineRef.current?.getFilterCoefficients() ?? []}
      />
    </div>
  );
}
