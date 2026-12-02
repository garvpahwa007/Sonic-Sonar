'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  FlipHorizontal,
  Music,
  Pause,
  Play,
  Send,
  Type,
  Upload,
  Webhook,
} from 'lucide-react';
import {
  CustomActionBinding,
  GestureEvent,
} from '@/lib/sonicsonar/types';

interface TeleprompterActionWorkspaceProps {
  latestGesture: GestureEvent | null;
  radialVelocityMps: number;
  continuousControl: boolean;
}

const INITIAL_SCRIPT = `Welcome to our live briefing.

Notice there is no clicker in my hand and our webcam is completely off.
Using 19.5 kilohertz continuous-wave ultrasound from standard laptop speakers, SonicSonar measures sub-decimeter Doppler shifts in real time.

[AIR-TAP] pauses or resumes this teleprompter hands-free.
[PUSH] increases reading speed or scrolls ahead.
[PULL] slows down or rewinds cleanly with a 380-millisecond recoil guard.
[SWIPE] jumps between paragraphs or skips media chapters.

You can edit or paste your own lecture script, wet-lab protocol, surgical checklist, or recipe directly into this studio, load local audio/video files on the Media tab, or trigger custom HTTP webhooks to automate external tools.`;

const DEFAULT_BINDINGS: CustomActionBinding[] = [
  {
    gesture: 'PUSH',
    label: 'Volume Up / Scroll Forward',
    webhookUrl: '',
    osKeyCombo: 'Up Arrow',
    enabled: true,
  },
  {
    gesture: 'PULL',
    label: 'Volume Down / Scroll Back',
    webhookUrl: '',
    osKeyCombo: 'Down Arrow',
    enabled: true,
  },
  {
    gesture: 'AIR_TAP',
    label: 'Play / Pause / Confirm',
    webhookUrl: '',
    osKeyCombo: 'Space',
    enabled: true,
  },
  {
    gesture: 'SWIPE_NEXT',
    label: 'Next Slide / Track',
    webhookUrl: '',
    osKeyCombo: 'Right Arrow',
    enabled: true,
  },
  {
    gesture: 'SWIPE_PREV',
    label: 'Previous Slide / Track',
    webhookUrl: '',
    osKeyCombo: 'Left Arrow',
    enabled: true,
  },
];

export const TeleprompterActionWorkspace: React.FC<TeleprompterActionWorkspaceProps> = ({
  latestGesture,
  radialVelocityMps,
  continuousControl,
}) => {
  const [subTab, setSubTab] = useState<'teleprompter' | 'media' | 'webhooks'>(
    'teleprompter'
  );

  // Teleprompter state
  const [scriptText, setScriptText] = useState<string>(INITIAL_SCRIPT);
  const [editingScript, setEditingScript] = useState<boolean>(false);
  const [isScrolling, setIsScrolling] = useState<boolean>(false);
  const [scrollSpeed, setScrollSpeed] = useState<number>(36); // px/sec
  const [fontSizePx, setFontSizePx] = useState<number>(26);
  const [mirrorHorizontal, setMirrorHorizontal] = useState<boolean>(false);
  const prompterRef = useRef<HTMLDivElement | null>(null);

  // Local media player state
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaName, setMediaName] = useState<string>('');
  const [isVideo, setIsVideo] = useState<boolean>(false);
  const [mediaVolume, setMediaVolume] = useState<number>(0.8);
  const [mediaPlaying, setMediaPlaying] = useState<boolean>(false);
  const mediaElRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);

  // Webhook dispatcher state
  const [bindings, setBindings] = useState<CustomActionBinding[]>(DEFAULT_BINDINGS);
  const [webhookLogs, setWebhookLogs] = useState<string[]>([]);

  const lastGestureIdRef = useRef<string | null>(null);

  // Teleprompter smooth rAF autoscroll
  useEffect(() => {
    if (!isScrolling || subTab !== 'teleprompter') return;
    let prev = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const dt = (now - prev) / 1000;
      prev = now;
      if (prompterRef.current) {
        prompterRef.current.scrollTop += scrollSpeed * dt;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isScrolling, scrollSpeed, subTab]);

  // Continuous radial velocity control on teleprompter
  useEffect(() => {
    if (
      !continuousControl ||
      subTab !== 'teleprompter' ||
      Math.abs(radialVelocityMps) < 0.16
    ) {
      return;
    }
    if (prompterRef.current) {
      prompterRef.current.scrollTop += radialVelocityMps * 18;
    }
  }, [radialVelocityMps, continuousControl, subTab]);

  // Fire webhooks + active subtab actions on gesture
  useEffect(() => {
    if (!latestGesture || latestGesture.id === lastGestureIdRef.current) return;
    lastGestureIdRef.current = latestGesture.id;

    // 1. Trigger configured HTTP Webhook if URL provided
    const match = bindings.find(
      (b) => b.gesture === latestGesture.type && b.enabled && b.webhookUrl.trim()
    );
    if (match) {
      const url = match.webhookUrl.trim();
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gesture: latestGesture.type,
          velocityMps: latestGesture.peakVelocityMps,
          dopplerShiftHz: latestGesture.dopplerShiftHz,
          confidence: latestGesture.confidence,
          timestamp: new Date().toISOString(),
        }),
      })
        .then((res) => {
          setWebhookLogs((prev) => [
            `[${new Date().toLocaleTimeString()}] POST ${url} → ${res.status}`,
            ...prev.slice(0, 14),
          ]);
        })
        .catch((err) => {
          setWebhookLogs((prev) => [
            `[${new Date().toLocaleTimeString()}] POST ${url} FAILED (${
              err instanceof Error ? err.message : 'CORS/Network'
            })`,
            ...prev.slice(0, 14),
          ]);
        });
    }

    // 2. Active tab controls
    if (subTab === 'teleprompter') {
      switch (latestGesture.type) {
        case 'AIR_TAP':
          setIsScrolling((s) => !s);
          break;
        case 'PUSH':
          setScrollSpeed((v) => Math.min(140, v + 14));
          if (prompterRef.current && !isScrolling) {
            prompterRef.current.scrollBy({ top: 130, behavior: 'smooth' });
          }
          break;
        case 'PULL':
          setScrollSpeed((v) => Math.max(12, v - 14));
          if (prompterRef.current && !isScrolling) {
            prompterRef.current.scrollBy({ top: -130, behavior: 'smooth' });
          }
          break;
        case 'SWIPE_NEXT':
          prompterRef.current?.scrollBy({ top: 240, behavior: 'smooth' });
          break;
        case 'SWIPE_PREV':
          prompterRef.current?.scrollBy({ top: -240, behavior: 'smooth' });
          break;
        case 'HOLD_TOGGLE':
          setMirrorHorizontal((m) => !m);
          break;
      }
    } else if (subTab === 'media' && mediaElRef.current) {
      const el = mediaElRef.current;
      switch (latestGesture.type) {
        case 'AIR_TAP':
          if (el.paused) {
            el.play().catch(() => {});
            setMediaPlaying(true);
          } else {
            el.pause();
            setMediaPlaying(false);
          }
          break;
        case 'PUSH': {
          const nextVol = Math.min(1, +(el.volume + 0.15).toFixed(2));
          el.volume = nextVol;
          setMediaVolume(nextVol);
          break;
        }
        case 'PULL': {
          const nextVol = Math.max(0, +(el.volume - 0.15).toFixed(2));
          el.volume = nextVol;
          setMediaVolume(nextVol);
          break;
        }
        case 'SWIPE_NEXT':
          el.currentTime = Math.min(el.duration || 0, el.currentTime + 10);
          break;
        case 'SWIPE_PREV':
          el.currentTime = Math.max(0, el.currentTime - 10);
          break;
      }
    }
  }, [latestGesture, subTab, bindings, isScrolling]);

  return (
    <div className="h-full flex flex-col gap-3">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-sonar-panel border border-sonar-border rounded-xl px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 bg-sonar-bg p-1 rounded-lg border border-sonar-border text-xs">
          <button
            type="button"
            onClick={() => setSubTab('teleprompter')}
            className={`px-3 py-1 rounded-md font-medium flex items-center gap-1.5 transition ${
              subTab === 'teleprompter'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Type className="w-3.5 h-3.5" /> Studio Teleprompter
          </button>
          <button
            type="button"
            onClick={() => setSubTab('media')}
            className={`px-3 py-1 rounded-md font-medium flex items-center gap-1.5 transition ${
              subTab === 'media'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Music className="w-3.5 h-3.5" /> Touchless Media Player
          </button>
          <button
            type="button"
            onClick={() => setSubTab('webhooks')}
            className={`px-3 py-1 rounded-md font-medium flex items-center gap-1.5 transition ${
              subTab === 'webhooks'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Webhook className="w-3.5 h-3.5" /> Webhooks &amp; Automation
          </button>
        </div>

        {subTab === 'teleprompter' && (
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <button
              type="button"
              onClick={() => setIsScrolling((s) => !s)}
              className={`px-3 py-1 rounded-lg font-medium flex items-center gap-1 border ${
                isScrolling
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
              }`}
            >
              {isScrolling ? (
                <>
                  <Pause className="w-3.5 h-3.5" /> Pause (Air-Tap)
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" /> Auto-Scroll (Air-Tap)
                </>
              )}
            </button>
            <span className="font-mono text-slate-300">{scrollSpeed} px/s</span>
            <input
              type="range"
              min={16}
              max={95}
              value={fontSizePx}
              onChange={(e) => setFontSizePx(Number(e.target.value))}
              className="w-20 accent-cyan-400"
              title="Font size"
            />
            <button
              type="button"
              onClick={() => setMirrorHorizontal((m) => !m)}
              className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 ${
                mirrorHorizontal
                  ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                  : 'bg-sonar-bg text-slate-300 border-sonar-border'
              }`}
              title="Mirror text for physical beam-splitter teleprompter glass"
            >
              <FlipHorizontal className="w-3.5 h-3.5" /> Mirror
            </button>
            <button
              type="button"
              onClick={() => setEditingScript((e) => !e)}
              className="px-2.5 py-1 rounded-lg bg-sonar-surface border border-sonar-border text-slate-200 hover:text-white"
            >
              {editingScript ? 'Done Editing' : 'Edit Script'}
            </button>
          </div>
        )}
      </div>

      {/* Sub-tab Content */}
      {subTab === 'teleprompter' && (
        <div className="flex-1 rounded-xl border border-sonar-border bg-[#04070D] relative overflow-hidden flex flex-col min-h-[420px]">
          {editingScript ? (
            <textarea
              value={scriptText}
              onChange={(e) => setScriptText(e.target.value)}
              className="flex-1 w-full bg-[#04070D] text-slate-100 p-6 font-sans text-base leading-relaxed focus:outline-none resize-none"
              placeholder="Paste your presentation script, recipe, or lab checklist here..."
            />
          ) : (
            <>
              {/* Eye-line reading guide */}
              <div className="pointer-events-none absolute inset-x-0 top-1/3 h-14 border-y border-cyan-400/25 bg-cyan-400/[0.03] z-10" />
              <div
                ref={prompterRef}
                style={{
                  fontSize: `${fontSizePx}px`,
                  transform: mirrorHorizontal ? 'scaleX(-1)' : undefined,
                }}
                className="flex-1 overflow-y-auto px-8 sm:px-16 py-24 text-slate-100 font-medium leading-relaxed whitespace-pre-wrap"
              >
                {scriptText}
              </div>
            </>
          )}
        </div>
      )}

      {subTab === 'media' && (
        <div className="flex-1 rounded-xl border border-sonar-border bg-sonar-panel p-6 flex flex-col items-center justify-center gap-4 min-h-[420px]">
          <label className="px-4 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 text-xs font-semibold cursor-pointer flex items-center gap-2">
            <Upload className="w-4 h-4" />
            Load Local Video or Audio File (.mp4, .webm, .mp3, .wav)
            <input
              type="file"
              accept="audio/*,video/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setMediaUrl(URL.createObjectURL(f));
                setMediaName(f.name);
                setIsVideo(f.type.startsWith('video/'));
                setMediaPlaying(false);
              }}
              className="hidden"
            />
          </label>

          {mediaUrl ? (
            <div className="w-full max-w-2xl flex flex-col items-center gap-3">
              <div className="text-xs font-mono text-slate-300">
                {mediaName} · {mediaPlaying ? 'PLAYING' : 'PAUSED'} · VOL{' '}
                {Math.round(mediaVolume * 100)}%
              </div>
              {isVideo ? (
                <video
                  ref={(el) => {
                    mediaElRef.current = el;
                  }}
                  src={mediaUrl}
                  controls
                  className="w-full max-h-[300px] rounded-xl border border-sonar-border bg-black"
                />
              ) : (
                <audio
                  ref={(el) => {
                    mediaElRef.current = el;
                  }}
                  src={mediaUrl}
                  controls
                  className="w-full"
                />
              )}
              <div className="text-xs font-mono text-slate-400 text-center">
                AIR-TAP: Play/Pause · PUSH/PULL: Volume ±15% · SWIPE: Seek ±10s
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400 max-w-md text-center">
              Load any media file from your computer to control playback, seeking, and volume completely hands-free via ultrasonic gestures.
            </p>
          )}
        </div>
      )}

      {subTab === 'webhooks' && (
        <div className="flex-1 rounded-xl border border-sonar-border bg-sonar-panel p-5 flex flex-col gap-4 min-h-[420px] overflow-y-auto">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Gesture-to-Webhook &amp; OS Shortcut Bindings
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Bind gestures to real HTTP POST webhooks (Home Assistant, local automation servers, IoT relays) or run the companion Python daemon for OS-wide keystrokes.
            </p>
          </div>

          <div className="space-y-2">
            {bindings.map((b, idx) => (
              <div
                key={b.gesture}
                className="p-3 rounded-lg bg-sonar-bg border border-sonar-border grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center text-xs"
              >
                <div className="md:col-span-2 font-mono font-semibold text-cyan-300">
                  {b.gesture}
                </div>
                <div className="md:col-span-3 text-slate-300">{b.label}</div>
                <div className="md:col-span-2 font-mono text-[11px] text-emerald-400">
                  OS Key: {b.osKeyCombo}
                </div>
                <div className="md:col-span-5 flex items-center gap-2">
                  <input
                    type="url"
                    value={b.webhookUrl}
                    onChange={(e) => {
                      const next = [...bindings];
                      next[idx] = { ...b, webhookUrl: e.target.value };
                      setBindings(next);
                    }}
                    placeholder="https://your-webhook-endpoint.local/trigger"
                    className="flex-1 bg-sonar-panel border border-sonar-border rounded px-2.5 py-1 text-xs text-slate-200 font-mono focus:outline-none focus:border-cyan-400"
                  />
                  <Send className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                </div>
              </div>
            ))}
          </div>

          {webhookLogs.length > 0 && (
            <div className="p-3 rounded-lg bg-[#05080F] border border-sonar-border font-mono text-[11px] text-slate-300 space-y-1 max-h-32 overflow-y-auto">
              {webhookLogs.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
