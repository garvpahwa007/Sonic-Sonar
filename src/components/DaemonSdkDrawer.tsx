'use client';

import React from 'react';
import { Code2, Download, Plug, Terminal, X } from 'lucide-react';
import { EngineConfig } from '@/lib/sonicsonar/types';

interface DaemonSdkDrawerProps {
  open: boolean;
  onClose: () => void;
  config: EngineConfig;
  onUpdateConfig: (partial: Partial<EngineConfig>) => void;
  onConnectPython: () => void;
}

export const DaemonSdkDrawer: React.FC<DaemonSdkDrawerProps> = ({
  open,
  onClose,
  config,
  onUpdateConfig,
  onConnectPython,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex justify-end">
      <div className="w-full max-w-xl bg-sonar-panel border-l border-sonar-border h-full flex flex-col shadow-2xl">
        <div className="px-5 py-3.5 border-b border-sonar-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
              Native Python OS Daemon &amp; TypeScript SDK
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

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {/* Native OS Controller Section */}
          <div className="p-4 rounded-xl bg-sonar-bg border border-sonar-border space-y-3">
            <div className="font-semibold text-sm text-slate-100">
              1. Control Keynote, PowerPoint, Spotify &amp; OS Apps System-Wide
            </div>
            <p className="text-slate-400 leading-relaxed">
              Browser tabs are sandboxed from injecting OS-level keystrokes into other desktop windows. Run the included{' '}
              <code className="text-cyan-300 font-mono">sonicsonar_daemon.py</code> script locally for{' '}
              <strong className="text-slate-200">&lt;10 ms PortAudio/sounddevice latency</strong> plus OS-wide touchless arrow/spacebar/media control AND live WebSocket telemetry into this UI.
            </p>

            <div className="flex flex-wrap gap-2">
              <a
                href="/engine/sonicsonar_daemon.py"
                download="sonicsonar_daemon.py"
                className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Download sonicsonar_daemon.py
              </a>
              <a
                href="/engine/requirements.txt"
                download="requirements.txt"
                className="px-3 py-1.5 rounded-lg bg-sonar-surface hover:bg-slate-800 text-slate-200 border border-sonar-border flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                requirements.txt
              </a>
            </div>

            <pre className="p-3 rounded-lg bg-[#05080F] border border-sonar-border font-mono text-[11px] text-slate-300 overflow-x-auto">
{`pip install -r requirements.txt
python sonicsonar_daemon.py --carrier 19500 --os-control`}
            </pre>

            <div className="pt-1 flex items-center gap-2">
              <input
                type="text"
                value={config.pythonWsUrl}
                onChange={(e) => onUpdateConfig({ pythonWsUrl: e.target.value })}
                className="flex-1 bg-sonar-panel border border-sonar-border rounded-lg px-3 py-1.5 font-mono text-slate-200"
                placeholder="ws://127.0.0.1:8765"
              />
              <button
                type="button"
                onClick={() => {
                  onConnectPython();
                  onClose();
                }}
                className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold flex items-center gap-1.5"
              >
                <Plug className="w-3.5 h-3.5" />
                Connect Daemon
              </button>
            </div>
          </div>

          {/* Embedded TypeScript SDK Guide */}
          <div className="p-4 rounded-xl bg-sonar-bg border border-sonar-border space-y-3">
            <div className="font-semibold text-sm text-slate-100 flex items-center gap-1.5">
              <Code2 className="w-4 h-4 text-cyan-400" />
              2. Drop-In TypeScript Web Audio SDK
            </div>
            <p className="text-slate-400 leading-relaxed">
              Embed camera-free ultrasonic gesture control into any React, Next.js, or Three.js web app using{' '}
              <code className="text-cyan-300 font-mono">SonicSonarEngine</code>:
            </p>
            <pre className="p-3 rounded-lg bg-[#05080F] border border-sonar-border font-mono text-[11px] text-cyan-200 overflow-x-auto">
{`import { SonicSonarEngine } from '@/lib/sonicsonar/audio-engine';

const sonar = new SonicSonarEngine();

sonar.onGesture((event) => {
  console.log(event.type, event.peakVelocityMps, event.dopplerShiftHz);
  // 'PUSH' | 'PULL' | 'AIR_TAP' | 'SWIPE_NEXT' | 'SWIPE_PREV' | 'HOLD_TOGGLE'
});

await sonar.startHardware();      // Emits 19.5 kHz & disables WebRTC AEC
await sonar.runFrequencySweep();  // Auto-locks onto best speaker carrier`}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
