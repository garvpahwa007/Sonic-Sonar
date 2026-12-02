'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderOpen,
  Maximize2,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { GestureEvent } from '@/lib/sonicsonar/types';

interface DocumentDeckWorkspaceProps {
  latestGesture: GestureEvent | null;
  radialVelocityMps: number;
  continuousControl: boolean;
}

interface SlideItem {
  title: string;
  subtitle: string;
  bullets: string[];
  codeOrFormula?: string;
  imageUrl?: string;
}

const DEFAULT_DECK: SlideItem[] = [
  {
    title: 'Acoustic Doppler Sensing Fundamentals',
    subtitle: 'Phase-Coherent 19.5 kHz Ultrasonic Hand Tracking',
    bullets: [
      'Standard 48 kHz laptop DACs & microphones capture frequencies cleanly up to 24 kHz (Nyquist limit).',
      'Emitting a continuous 19.5 kHz pure sine wave creates an invisible near-field acoustic field above adult hearing.',
      'Hand motion at radial velocity v shifts reflected acoustic echoes proportionally without any optical camera.',
    ],
    codeOrFormula: 'Δf = (2 · v · f₀) / c   |   At f₀ = 19.5 kHz, v = 0.85 m/s  ⇒  Δf = +96.6 Hz',
  },
  {
    title: 'Sub-15ms Signal Processing Pipeline',
    subtitle: '4th-Order Butterworth Bandpass + 8192-Point Blackman-Harris STFT',
    bullets: [
      'Cascaded 4th-order Butterworth highpass/bandpass rejects audible room speech, music, and applause (<12 kHz) by >65 dB.',
      '4-term Blackman-Harris window achieves -92 dB sidelobe suppression so -70 dBFS hand echoes resolve cleanly beside the carrier.',
      'Per-bin adaptive stationary baseline subtraction isolates dynamic Doppler sidebands from speaker-to-mic direct coupling.',
    ],
    codeOrFormula: 'Resolution: 48,000 Hz / 8,192 = 5.86 Hz/bin  (0.051 m/s velocity granularity)',
  },
  {
    title: 'Kinematics State Machine & Recoil Guard',
    subtitle: 'Eliminating Return-Stroke False Positives (Gupta et al., SoundWave)',
    bullets: [
      'Dual-threshold hysteresis (onset vs. 48% release) prevents gesture state chatter on slow hand deceleration.',
      '380 ms Recoil Guard suppresses weaker opposite-polarity return motion when relaxing your hand after a Push or Pull.',
      'Direct apex reversal detector distinguishes an intentional crisp Air-Tap (<260 ms forward-back bounce) from a sustained Push.',
    ],
    codeOrFormula: 'Relative Dominance Gate: |E₊(dB) - E₋(dB)| ≥ 4.5 dB  ⇒  Directional vs. Cross-Swipe',
  },
  {
    title: 'Real-World Touchless Applications',
    subtitle: 'Drop Any PDF, Markdown Doc, or Slide Images Above to Control Hands-Free',
    bullets: [
      'Sterile Operating Rooms & Wet Labs: Scrub MRI slices, protocols, and schematics without contaminating gloves.',
      'Live Keynotes & Technical Demos: Advance slides, zoom code blocks, and toggle laser spotlight without a clicker.',
      'Privacy-Critical Workstations: Zero video frames ever captured (video: false enforced at hardware stream initialization).',
    ],
    codeOrFormula: 'Swipe = Next/Prev Slide  ·  Push/Pull = Zoom/Scroll  ·  Air-Tap = Spotlight Focus',
  },
];

export const DocumentDeckWorkspace: React.FC<DocumentDeckWorkspaceProps> = ({
  latestGesture,
  radialVelocityMps,
  continuousControl,
}) => {
  const [slides, setSlides] = useState<SlideItem[]>(DEFAULT_DECK);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfName, setPdfName] = useState<string>('');
  const [pdfPage, setPdfPage] = useState<number>(1);
  const [zoom, setZoom] = useState<number>(1.0);
  const [spotlight, setSpotlight] = useState<boolean>(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastGestureIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!latestGesture || latestGesture.id === lastGestureIdRef.current) return;
    lastGestureIdRef.current = latestGesture.id;

    switch (latestGesture.type) {
      case 'SWIPE_NEXT':
        if (pdfUrl) {
          setPdfPage((p) => p + 1);
        } else {
          setCurrentIdx((i) => Math.min(slides.length - 1, i + 1));
        }
        break;
      case 'SWIPE_PREV':
        if (pdfUrl) {
          setPdfPage((p) => Math.max(1, p - 1));
        } else {
          setCurrentIdx((i) => Math.max(0, i - 1));
        }
        break;
      case 'PUSH':
        setZoom((z) => Math.min(1.85, +(z + 0.15).toFixed(2)));
        break;
      case 'PULL':
        setZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)));
        break;
      case 'AIR_TAP':
        setSpotlight((s) => !s);
        break;
      case 'HOLD_TOGGLE':
        setZoom(1.0);
        break;
    }
  }, [latestGesture, pdfUrl, slides.length]);

  useEffect(() => {
    if (!continuousControl || Math.abs(radialVelocityMps) < 0.16) return;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop -= radialVelocityMps * 22;
    }
  }, [radialVelocityMps, continuousControl]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const first = files[0];
    const lower = first.name.toLowerCase();

    if (lower.endsWith('.pdf')) {
      const url = URL.createObjectURL(first);
      setPdfUrl(url);
      setPdfName(first.name);
      setPdfPage(1);
      return;
    }

    if (files.every((f) => f.type.startsWith('image/'))) {
      setPdfUrl(null);
      const imgSlides: SlideItem[] = files.map((f, idx) => ({
        title: f.name,
        subtitle: `Slide ${idx + 1} of ${files.length}`,
        bullets: [],
        imageUrl: URL.createObjectURL(f),
      }));
      setSlides(imgSlides);
      setCurrentIdx(0);
      return;
    }

    // Parse Markdown or plain text/code into navigable sections
    const text = await first.text();
    setPdfUrl(null);
    const sections = text.split(/\n(?=##?\s)/g).filter((s) => s.trim().length > 0);
    if (sections.length > 1) {
      const parsed: SlideItem[] = sections.map((sec, idx) => {
        const lines = sec.trim().split(/\r?\n/);
        const heading = lines[0].replace(/^#+\s*/, '').trim() || `Section ${idx + 1}`;
        const bodyLines = lines
          .slice(1)
          .map((l) => l.replace(/^[-*]\s*/, '').trim())
          .filter(Boolean);
        return {
          title: heading,
          subtitle: `${first.name} · Section ${idx + 1}/${sections.length}`,
          bullets: bodyLines.slice(0, 8),
        };
      });
      setSlides(parsed);
    } else {
      const lines = text.split(/\r?\n/);
      const chunked: SlideItem[] = [];
      for (let i = 0; i < lines.length; i += 18) {
        chunked.push({
          title: `${first.name} (Lines ${i + 1}–${Math.min(lines.length, i + 18)})`,
          subtitle: 'Touchless Document & Code Reader',
          bullets: [],
          codeOrFormula: lines.slice(i, i + 18).join('\n'),
        });
      }
      setSlides(chunked.length > 0 ? chunked : DEFAULT_DECK);
    }
    setCurrentIdx(0);
  };

  const slide = slides[Math.min(slides.length - 1, Math.max(0, currentIdx))];

  return (
    <div className="h-full flex flex-col gap-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-sonar-panel border border-sonar-border rounded-xl px-3.5 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-sonar-cyan" />
            Touchless Deck, PDF &amp; Document Reader
          </span>

          <div className="flex items-center gap-1 bg-sonar-bg border border-sonar-border rounded-lg p-0.5">
            <button
              type="button"
              onClick={() =>
                pdfUrl
                  ? setPdfPage((p) => Math.max(1, p - 1))
                  : setCurrentIdx((i) => Math.max(0, i - 1))
              }
              className="p-1 rounded hover:bg-sonar-surface text-slate-300"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-mono text-cyan-300">
              {pdfUrl ? `Page ${pdfPage}` : `${currentIdx + 1} / ${slides.length}`}
            </span>
            <button
              type="button"
              onClick={() =>
                pdfUrl
                  ? setPdfPage((p) => p + 1)
                  : setCurrentIdx((i) => Math.min(slides.length - 1, i + 1))
              }
              className="p-1 rounded hover:bg-sonar-surface text-slate-300"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)))}
            className="p-1.5 rounded-lg bg-sonar-bg border border-sonar-border text-slate-300 hover:text-white"
            title="Zoom Out (Pull)"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-mono text-slate-300">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.85, +(z + 0.15).toFixed(2)))}
            className="p-1.5 rounded-lg bg-sonar-bg border border-sonar-border text-slate-300 hover:text-white"
            title="Zoom In (Push)"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setSpotlight((s) => !s)}
            className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1 transition ${
              spotlight
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-sonar-bg text-slate-300 border-sonar-border hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" /> Focus Spotlight
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label className="px-3 py-1 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-cyan-300 border border-cyan-500/30 cursor-pointer flex items-center gap-1.5">
            <FolderOpen className="w-3.5 h-3.5" />
            Open PDF / .MD / Slides
            <input
              type="file"
              accept=".pdf,.md,.txt,.py,.ts,.tsx,.json,image/*"
              multiple
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
          {pdfUrl && (
            <button
              type="button"
              onClick={() => setPdfUrl(null)}
              className="px-2.5 py-1 rounded-lg text-xs bg-sonar-bg border border-sonar-border text-slate-300 hover:text-white flex items-center gap-1"
            >
              <Maximize2 className="w-3 h-3" /> Built-in Deck
            </button>
          )}
        </div>
      </div>

      {/* Reader Surface */}
      <div
        ref={scrollContainerRef}
        className={`flex-1 rounded-xl border bg-sonar-panel p-6 overflow-y-auto transition relative min-h-[420px] flex flex-col justify-between ${
          spotlight
            ? 'border-cyan-400/70 shadow-[0_0_40px_rgba(0,229,255,0.12)]'
            : 'border-sonar-border'
        }`}
      >
        {pdfUrl ? (
          <div className="flex-1 flex flex-col gap-2 h-full min-h-[400px]">
            <div className="text-xs font-mono text-slate-400">
              LOADED PDF: <span className="text-slate-200">{pdfName}</span> · Swipe to turn pages
            </div>
            <iframe
              key={`${pdfUrl}#page=${pdfPage}&zoom=${Math.round(zoom * 100)}`}
              src={`${pdfUrl}#page=${pdfPage}&zoom=${Math.round(zoom * 100)}`}
              title={pdfName}
              className="w-full flex-1 min-h-[380px] rounded-lg border border-sonar-border bg-white"
            />
          </div>
        ) : (
          <div
            style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
            className="max-w-3xl mx-auto w-full my-auto transition-transform duration-150 space-y-5"
          >
            <div>
              <div className="text-xs font-mono uppercase tracking-widest text-cyan-400 mb-1.5">
                {slide.subtitle}
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-slate-100 leading-tight">
                {slide.title}
              </h2>
            </div>

            {slide.imageUrl && (
              <div className="rounded-xl overflow-hidden border border-sonar-border bg-sonar-bg flex justify-center p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={slide.imageUrl}
                  alt={slide.title}
                  className="max-h-[320px] object-contain rounded"
                />
              </div>
            )}

            {slide.bullets.length > 0 && (
              <ul className="space-y-3">
                {slide.bullets.map((b, i) => (
                  <li
                    key={i}
                    className={`flex items-start gap-3 p-3 rounded-lg border transition ${
                      spotlight && i === 0
                        ? 'bg-cyan-500/10 border-cyan-400/50 text-white'
                        : 'bg-sonar-bg/70 border-sonar-border/80 text-slate-200'
                    }`}
                  >
                    <span className="font-mono text-xs text-cyan-400 mt-0.5">
                      0{i + 1}
                    </span>
                    <span className="text-sm leading-relaxed">{b}</span>
                  </li>
                ))}
              </ul>
            )}

            {slide.codeOrFormula && (
              <pre className="p-4 rounded-xl bg-[#05080F] border border-cyan-500/30 text-cyan-300 font-mono text-xs sm:text-sm overflow-x-auto">
                {slide.codeOrFormula}
              </pre>
            )}
          </div>
        )}

        {/* Slide Progress Dots */}
        {!pdfUrl && (
          <div className="pt-6 flex items-center justify-between border-t border-sonar-border/60 mt-6 text-xs text-slate-400">
            <div className="flex items-center gap-1.5">
              {slides.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setCurrentIdx(idx)}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === currentIdx ? 'w-7 bg-cyan-400' : 'w-2 bg-slate-700'
                  }`}
                />
              ))}
            </div>
            <div className="font-mono text-[11px]">
              SWIPE: Next/Prev · PUSH/PULL: Zoom · AIR-TAP: Spotlight
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
