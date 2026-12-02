import {
  BlackmanHarrisFFT,
  ButterworthBandpass4thOrder,
  SPEED_OF_SOUND_MPS,
} from './dsp-math';
import {
  DopplerGestureClassifier,
  ZOOM_SPAN_HZ,
  ZOOM_SPECTRUM_BINS,
} from './gesture-classifier';
import {
  BiquadCoeffs,
  EngineConfig,
  EngineSourceMode,
  EngineState,
  FrequencySweepPoint,
  GestureEvent,
  GestureType,
  HardwareDiagnostics,
  TelemetryFrame,
} from './types';

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  carrierHz: 19500,
  outputGain: 0.55,
  sensitivity: 1.0,
  deadbandHz: 26,
  maxDopplerHz: 340,
  recoilGuardMs: 380,
  enableAirTap: true,
  continuousControl: true,
  selectedMicDeviceId: '',
  pythonWsUrl: 'ws://127.0.0.1:8765',
};

const FFT_SIZE = 8192;

type TelemetryListener = (frame: TelemetryFrame) => void;
type GestureListener = (gesture: GestureEvent) => void;
type StateListener = (state: EngineState, errorMsg: string | null) => void;

export class SonicSonarEngine {
  private config: EngineConfig = { ...DEFAULT_ENGINE_CONFIG };
  private state: EngineState = 'idle';
  private sourceMode: EngineSourceMode = 'hardware';
  private lastError: string | null = null;

  // Web Audio graph
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private hpfStage1: BiquadFilterNode | null = null;
  private hpfStage2: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private leftAnalyser: AnalyserNode | null = null;
  private rightAnalyser: AnalyserNode | null = null;
  private oscillator: OscillatorNode | null = null;
  private outputGainNode: GainNode | null = null;

  // DSP instances
  private fft = new BlackmanHarrisFFT(FFT_SIZE);
  private bandpass = new ButterworthBandpass4thOrder(48000, 19500, 1300);
  private classifier = new DopplerGestureClassifier();

  private timeDomainBuf = new Float32Array(FFT_SIZE);
  private leftBuf = new Float32Array(2048);
  private rightBuf = new Float32Array(2048);
  private magDbBuf = new Float32Array(FFT_SIZE / 2 + 1);

  // Test Bench 48kHz PCM ring buffer & phase accumulators
  private synthRingBuf = new Float32Array(FFT_SIZE);
  private synthChunkIn = new Float32Array(800);
  private synthChunkFiltered = new Float32Array(800);
  private synthCarrierPhase = 0;
  private synthEchoPhase = 0;
  private synthEchoRecedePhase = 0;
  private synthClutterPhase = 0;
  private synthTargetVelocityMps = 0;
  private synthCurrentVelocityMps = 0;
  private synthEchoAmplitude = 0.0008;
  private synthStereoBias = 0;
  private synthScheduleQueue: Array<{
    untilMs: number;
    velocityMps: number;
    echoAmp: number;
    stereoBias?: number;
  }> = [];

  // Python WebSocket client
  private ws: WebSocket | null = null;

  private rafId: number | null = null;
  private diagnostics: HardwareDiagnostics | null = null;
  private sweepResults: FrequencySweepPoint[] = [];

  private telemetryListeners = new Set<TelemetryListener>();
  private gestureListeners = new Set<GestureListener>();
  private stateListeners = new Set<StateListener>();

  getConfig(): EngineConfig {
    return { ...this.config };
  }

  getState(): EngineState {
    return this.state;
  }

  getSourceMode(): EngineSourceMode {
    return this.sourceMode;
  }

  getDiagnostics(): HardwareDiagnostics | null {
    return this.diagnostics;
  }

  getSweepResults(): FrequencySweepPoint[] {
    return [...this.sweepResults];
  }

  getFilterCoefficients(): BiquadCoeffs[] {
    return this.bandpass.getCoefficients();
  }

  onTelemetry(fn: TelemetryListener): () => void {
    this.telemetryListeners.add(fn);
    return () => this.telemetryListeners.delete(fn);
  }

  onGesture(fn: GestureListener): () => void {
    this.gestureListeners.add(fn);
    return () => this.gestureListeners.delete(fn);
  }

  onStateChange(fn: StateListener): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  private setState(state: EngineState, error: string | null = null): void {
    this.state = state;
    this.lastError = error;
    this.stateListeners.forEach((fn) => fn(state, error));
  }

  updateConfig(partial: Partial<EngineConfig>): void {
    const prevCarrier = this.config.carrierHz;
    const prevGain = this.config.outputGain;
    this.config = { ...this.config, ...partial };

    const fs = this.audioCtx?.sampleRate ?? 48000;
    if (partial.carrierHz && partial.carrierHz !== prevCarrier) {
      this.bandpass = new ButterworthBandpass4thOrder(fs, this.config.carrierHz, 1300);
      this.classifier.reset();
      if (this.oscillator && this.audioCtx) {
        const now = this.audioCtx.currentTime;
        this.oscillator.frequency.setValueAtTime(this.oscillator.frequency.value, now);
        this.oscillator.frequency.linearRampToValueAtTime(this.config.carrierHz, now + 0.04);
      }
      if (this.hpfStage1 && this.hpfStage2 && this.audioCtx) {
        const hpfCutoff = Math.max(12000, this.config.carrierHz - 1400);
        this.hpfStage1.frequency.setValueAtTime(hpfCutoff, this.audioCtx.currentTime);
        this.hpfStage2.frequency.setValueAtTime(hpfCutoff, this.audioCtx.currentTime);
      }
    }

    if (partial.outputGain !== undefined && partial.outputGain !== prevGain) {
      if (this.outputGainNode && this.audioCtx) {
        const now = this.audioCtx.currentTime;
        this.outputGainNode.gain.setValueAtTime(this.outputGainNode.gain.value, now);
        this.outputGainNode.gain.linearRampToValueAtTime(this.config.outputGain, now + 0.05);
      }
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'config', config: this.config }));
    }
  }

  static async listMicrophones(): Promise<MediaDeviceInfo[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'audioinput');
    } catch {
      return [];
    }
  }

  /**
   * Starts the real full-duplex laptop speaker + microphone ultrasonic Doppler engine.
   */
  async startHardware(): Promise<void> {
    await this.stop();
    this.sourceMode = 'hardware';
    this.setState('initializing');

    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.setState(
        'error',
        'Web Audio / getUserMedia unavailable in this browser context. Ensure HTTPS or localhost, or switch to Acoustic Wave Lab / Python Daemon.'
      );
      return;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({
        sampleRate: 48000,
        latencyHint: 'interactive',
      });
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.audioCtx = ctx;

      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: { ideal: false },
        noiseSuppression: { ideal: false },
        autoGainControl: { ideal: false },
        channelCount: { ideal: 2 },
        sampleRate: { ideal: 48000 },
      };
      if (this.config.selectedMicDeviceId) {
        audioConstraints.deviceId = { exact: this.config.selectedMicDeviceId };
      }

      // STRICT PRIVACY: video is explicitly false — zero cameras ever accessed
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      this.micStream = stream;

      const audioTrack = stream.getAudioTracks()[0];
      const settings = audioTrack?.getSettings?.() ?? {};
      const actualFs = ctx.sampleRate;
      const nyquist = actualFs / 2;
      const ultrasonicCapable = nyquist >= 20000;

      // Adapt carrier safely if hardware runs at 44.1 kHz
      if (this.config.carrierHz > nyquist - 1200 && ultrasonicCapable) {
        this.config.carrierHz = Math.floor((nyquist - 1500) / 500) * 500;
      }

      let warningMessage: string | null = null;
      if (!ultrasonicCapable) {
        warningMessage = `Audio sample rate is ${actualFs} Hz (Nyquist ${nyquist} Hz). You may have a Bluetooth headset mic active. Select your laptop's Built-in Microphone for 44.1/48 kHz ultrasonic capture.`;
      } else if (settings.echoCancellation === true) {
        warningMessage =
          'Browser kept Acoustic Echo Cancellation ON, which may attenuate the speaker tone. Using built-in mic without OS voice isolation gives strongest echoes.';
      }

      this.diagnostics = {
        sampleRate: actualFs,
        nyquistHz: nyquist,
        micLabel: audioTrack?.label || 'Default Microphone',
        deviceId: settings.deviceId || 'default',
        channelCount: settings.channelCount || 1,
        echoCancellation:
          typeof settings.echoCancellation === 'boolean' ? settings.echoCancellation : null,
        noiseSuppression:
          typeof settings.noiseSuppression === 'boolean' ? settings.noiseSuppression : null,
        autoGainControl:
          typeof settings.autoGainControl === 'boolean' ? settings.autoGainControl : null,
        videoTracksRequested: 0,
        ultrasonicCapable,
        warningMessage,
      };

      this.bandpass = new ButterworthBandpass4thOrder(actualFs, this.config.carrierHz, 1300);
      this.classifier.reset();

      // Build continuous sample-accurate 4th-order Butterworth Highpass before AnalyserNode
      const micSource = ctx.createMediaStreamSource(stream);
      const hpfCutoff = Math.max(10000, Math.min(this.config.carrierHz - 1400, nyquist * 0.85));

      const hpf1 = ctx.createBiquadFilter();
      hpf1.type = 'highpass';
      hpf1.frequency.value = hpfCutoff;
      hpf1.Q.value = 0.5411961;

      const hpf2 = ctx.createBiquadFilter();
      hpf2.type = 'highpass';
      hpf2.frequency.value = hpfCutoff;
      hpf2.Q.value = 1.306563;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0;

      micSource.connect(hpf1);
      hpf1.connect(hpf2);
      hpf2.connect(analyser);

      // Optional stereo channel split for left/right swipe directionality
      if ((settings.channelCount ?? 1) >= 2) {
        const splitter = ctx.createChannelSplitter(2);
        const lAna = ctx.createAnalyser();
        const rAna = ctx.createAnalyser();
        lAna.fftSize = 2048;
        rAna.fftSize = 2048;
        hpf2.connect(splitter);
        splitter.connect(lAna, 0);
        splitter.connect(rAna, 1);
        this.leftAnalyser = lAna;
        this.rightAnalyser = rAna;
      }

      // Ultrasonic continuous wave sine emitter with click-free 80ms linear envelope
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(this.config.carrierHz, ctx.currentTime);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(this.config.outputGain, ctx.currentTime + 0.08);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();

      this.micSource = micSource;
      this.hpfStage1 = hpf1;
      this.hpfStage2 = hpf2;
      this.analyser = analyser;
      this.oscillator = osc;
      this.outputGainNode = gain;

      this.setState('running');
      this.startLoop();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Microphone permission denied or audio hardware unavailable.';
      await this.stop();
      this.setState(
        'error',
        `Hardware initialization failed: ${msg}. Grant microphone access in your browser URL bar, or open the standalone Vercel HTTPS URL.`
      );
    }
  }

  /**
   * Starts real 48 kHz PCM Acoustic Wave Synthesizer Test Bench (runs identical Butterworth + 8192-pt FFT + Classifier).
   */
  async startTestBench(): Promise<void> {
    await this.stop();
    this.sourceMode = 'test_bench';
    this.bandpass = new ButterworthBandpass4thOrder(48000, this.config.carrierHz, 1300);
    this.classifier.reset();
    this.synthRingBuf.fill(0);
    this.synthCarrierPhase = 0;
    this.synthEchoPhase = 0;
    this.synthClutterPhase = 0;
    this.synthScheduleQueue = [];

    this.diagnostics = {
      sampleRate: 48000,
      nyquistHz: 24000,
      micLabel: '48 kHz Synthetic PCM Acoustic Channel (Real DSP Pipeline)',
      deviceId: 'pcm-test-bench',
      channelCount: 2,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      videoTracksRequested: 0,
      ultrasonicCapable: true,
      warningMessage: null,
    };

    // Warm up synthetic ring buffer with 8192 stationary carrier + room clutter samples
    for (let b = 0; b < 12; b++) {
      this.stepSyntheticPcmChunk(48000);
    }

    this.setState('running');
    this.startLoop();
  }

  /**
   * Connects to local Python <10ms DSP & OS Control daemon (ws://127.0.0.1:8765).
   */
  async startPythonDaemon(): Promise<void> {
    await this.stop();
    this.sourceMode = 'python_daemon';
    this.setState('initializing');

    try {
      const ws = new WebSocket(this.config.pythonWsUrl);
      this.ws = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'config', config: this.config }));
        this.diagnostics = {
          sampleRate: 48000,
          nyquistHz: 24000,
          micLabel: `Python SciPy/sounddevice Daemon (${this.config.pythonWsUrl})`,
          deviceId: 'python-sounddevice',
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          videoTracksRequested: 0,
          ultrasonicCapable: true,
          warningMessage: null,
        };
        this.setState('running');
      };

      ws.onmessage = (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          if (payload.type === 'telemetry' && payload.frame) {
            const f = payload.frame;
            const frame: TelemetryFrame = {
              timestamp: performance.now(),
              frameIndex: f.frameIndex ?? 0,
              source: 'python_daemon',
              sampleRate: f.sampleRate ?? 48000,
              fftSize: f.fftSize ?? 8192,
              binWidthHz: (f.sampleRate ?? 48000) / (f.fftSize ?? 8192),
              carrierHz: f.carrierHz ?? this.config.carrierHz,
              carrierPeakDb: f.carrierPeakDb ?? -20,
              noiseFloorDb: f.noiseFloorDb ?? -90,
              snrDb: f.snrDb ?? 70,
              deadbandHz: f.deadbandHz ?? 26,
              upperBandScoreDb: f.upperBandScoreDb ?? 0,
              lowerBandScoreDb: f.lowerBandScoreDb ?? 0,
              dopplerShiftHz: f.dopplerShiftHz ?? 0,
              radialVelocityMps: f.radialVelocityMps ?? 0,
              smoothedDisplacement: f.smoothedDisplacement ?? 0,
              stereoAsymmetry: f.stereoAsymmetry ?? 0,
              processingTimeMs: f.processingTimeMs ?? 1.2,
              isCalibrated: f.isCalibrated ?? true,
              activeState: f.activeState ?? 'IDLE',
              spectrumDb: new Float32Array(f.spectrumDb ?? ZOOM_SPECTRUM_BINS),
              baselineDb: new Float32Array(f.baselineDb ?? ZOOM_SPECTRUM_BINS),
              spectrumFreqsHz: this.makeZoomFreqs(f.carrierHz ?? this.config.carrierHz),
            };
            this.telemetryListeners.forEach((fn) => fn(frame));
          } else if (payload.type === 'gesture' && payload.gesture) {
            const g: GestureEvent = {
              ...payload.gesture,
              timestamp: performance.now(),
              source: 'python_daemon',
            };
            this.gestureListeners.forEach((fn) => fn(g));
          }
        } catch {
          // ignore malformed packet
        }
      };

      ws.onerror = () => {
        this.setState(
          'error',
          `Could not connect to Python daemon at ${this.config.pythonWsUrl}. Run "python engine/sonicsonar_daemon.py" locally or use Live Browser Hardware mode.`
        );
      };

      ws.onclose = () => {
        if (this.sourceMode === 'python_daemon' && this.state === 'running') {
          this.setState('idle');
        }
      };
    } catch (err) {
      this.setState(
        'error',
        err instanceof Error ? err.message : 'Failed to connect to Python daemon.'
      );
    }
  }

  private makeZoomFreqs(carrierHz: number): Float32Array {
    const arr = new Float32Array(ZOOM_SPECTRUM_BINS);
    const step = (2 * ZOOM_SPAN_HZ) / (ZOOM_SPECTRUM_BINS - 1);
    for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
      arr[i] = carrierHz - ZOOM_SPAN_HZ + i * step;
    }
    return arr;
  }

  /**
   * Plays an audible 880->1320 Hz verification chime so the user can confirm speaker volume isn't muted.
   */
  async playAudibleTestPing(): Promise<void> {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = this.audioCtx ?? new AudioCtx();
      if (ctx.state === 'suspended') await ctx.resume();

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.14);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);

      if (!this.audioCtx) {
        setTimeout(() => ctx.close(), 350);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Runs a real 1.5s multi-frequency speaker-to-mic SNR sweep (17.5 kHz .. 20.5 kHz) and picks optimal carrier.
   */
  async runFrequencySweep(): Promise<FrequencySweepPoint[]> {
    if (this.getState() !== 'running' && this.getState() !== 'calibrating') {
      await this.startHardware();
      if (this.getState() !== 'running') return [];
    }

    this.setState('sweeping');
    const candidates = [17500, 18000, 18500, 19000, 19500, 20000, 20500];
    const fs = this.audioCtx?.sampleRate ?? 48000;
    const nyquist = fs / 2;
    const validFreqs = candidates.filter((f) => f < nyquist - 900);
    const results: FrequencySweepPoint[] = [];

    for (const freq of validFreqs) {
      this.updateConfig({ carrierHz: freq });
      await new Promise((r) => setTimeout(r, 210));

      let carrierDb = -100;
      let noiseFloorDb = -105;

      if (this.sourceMode === 'hardware' && this.analyser) {
        this.analyser.getFloatTimeDomainData(this.timeDomainBuf);
        this.fft.computeMagnitudeDb(this.timeDomainBuf, this.magDbBuf);
        const binWidth = fs / FFT_SIZE;
        const k0 = Math.round(freq / binWidth);
        carrierDb = -120;
        for (let k = Math.max(0, k0 - 3); k <= Math.min(this.magDbBuf.length - 1, k0 + 3); k++) {
          carrierDb = Math.max(carrierDb, this.magDbBuf[k]);
        }
        let nSum = 0;
        let nCnt = 0;
        for (let off = 55; off <= 85; off++) {
          if (k0 - off >= 0) {
            nSum += this.magDbBuf[k0 - off];
            nCnt++;
          }
          if (k0 + off < this.magDbBuf.length) {
            nSum += this.magDbBuf[k0 + off];
            nCnt++;
          }
        }
        noiseFloorDb = nCnt > 0 ? nSum / nCnt : -105;
      } else {
        // Synthetic realistic laptop speaker curve for Test Bench
        const rolloff = freq > 19500 ? (freq - 19500) * 0.006 : 0;
        carrierDb = -18.5 - rolloff;
        noiseFloorDb = -88.0;
      }

      results.push({
        frequencyHz: freq,
        carrierDb,
        noiseFloorDb,
        snrDb: Math.max(0, carrierDb - noiseFloorDb),
        recommended: false,
      });
    }

    // Prefer inaudible >= 18.5 kHz if SNR >= 22 dB and within 6 dB of overall best
    if (results.length > 0) {
      const overallBest = results.reduce((a, b) => (b.snrDb > a.snrDb ? b : a));
      const inaudibleCandidates = results.filter(
        (r) => r.frequencyHz >= 18500 && r.snrDb >= Math.max(20, overallBest.snrDb - 6)
      );
      const chosen =
        inaudibleCandidates.length > 0
          ? inaudibleCandidates.reduce((a, b) => (b.snrDb > a.snrDb ? b : a))
          : overallBest;
      chosen.recommended = true;
      this.updateConfig({ carrierHz: chosen.frequencyHz });
    }

    this.sweepResults = results;
    if (this.getState() === 'sweeping') {
      this.setState('running');
    }

    // Automatically run quick baseline calibration at chosen carrier
    await this.calibrateNoiseFloor(1100);
    return results;
  }

  /**
   * Captures stationary room & speaker skirt baseline over `durationMs` (default 1400 ms).
   */
  async calibrateNoiseFloor(durationMs = 1400): Promise<boolean> {
    if (this.getState() !== 'running') return false;
    if (this.sourceMode === 'python_daemon' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'calibrate' }));
      return true;
    }
    this.setState('calibrating');
    this.classifier.beginCalibration();
    await new Promise((r) => setTimeout(r, durationMs));
    const ok = this.classifier.finishCalibration();
    if (this.getState() === 'calibrating') {
      this.setState('running');
    }
    return ok;
  }

  /**
   * Injects a real physical hand velocity trajectory into the 48 kHz PCM Acoustic Synthesizer (Test Bench mode)
   * so users can verify exact Doppler waveform math for any gesture.
   */
  injectPhysicalHandWave(gesture: GestureType): void {
    const now = performance.now();
    this.synthScheduleQueue = [];
    switch (gesture) {
      case 'PUSH':
        this.synthScheduleQueue.push(
          { untilMs: now + 220, velocityMps: 0.95, echoAmp: 0.018 },
          { untilMs: now + 480, velocityMps: -0.28, echoAmp: 0.004 } // natural slow recoil (tests recoil guard!)
        );
        break;
      case 'PULL':
        this.synthScheduleQueue.push(
          { untilMs: now + 220, velocityMps: -0.95, echoAmp: 0.018 },
          { untilMs: now + 480, velocityMps: 0.28, echoAmp: 0.004 }
        );
        break;
      case 'AIR_TAP':
        this.synthScheduleQueue.push(
          { untilMs: now + 110, velocityMps: 1.05, echoAmp: 0.02 },
          { untilMs: now + 140, velocityMps: 0.0, echoAmp: 0.015 },
          { untilMs: now + 255, velocityMps: -1.05, echoAmp: 0.02 }
        );
        break;
      case 'SWIPE_NEXT':
        this.synthScheduleQueue.push({
          untilMs: now + 170,
          velocityMps: 1.1,
          echoAmp: 0.022,
          stereoBias: 0.45,
        });
        // Add simultaneous receding tail inside synth
        this.synthStereoBias = 0.45;
        break;
      case 'SWIPE_PREV':
        this.synthScheduleQueue.push({
          untilMs: now + 170,
          velocityMps: 1.1,
          echoAmp: 0.022,
          stereoBias: -0.45,
        });
        this.synthStereoBias = -0.45;
        break;
      case 'HOLD_TOGGLE':
        this.synthScheduleQueue.push(
          { untilMs: now + 300, velocityMps: 0.36, echoAmp: 0.008 },
          { untilMs: now + 600, velocityMps: -0.34, echoAmp: 0.008 },
          { untilMs: now + 920, velocityMps: 0.36, echoAmp: 0.008 }
        );
        break;
    }
  }

  /**
   * Continuous physical velocity setter for interactive Virtual Hand Pad in Test Bench mode.
   */
  setSyntheticHandVelocity(velocityMps: number, proximity0to1 = 0.7): void {
    this.synthTargetVelocityMps = Math.max(-2.8, Math.min(2.8, velocityMps));
    this.synthEchoAmplitude = Math.abs(velocityMps) > 0.05 ? 0.003 + proximity0to1 * 0.02 : 0.0005;
  }

  private stepSyntheticPcmChunk(fs: number): { stereoBias: number } {
    const now = performance.now();
    while (this.synthScheduleQueue.length > 0 && now > this.synthScheduleQueue[0].untilMs) {
      this.synthScheduleQueue.shift();
    }

    let targetVel = this.synthTargetVelocityMps;
    let echoAmp = this.synthEchoAmplitude;
    let bipolarPassBy = false;
    let stereoBias = 0;

    if (this.synthScheduleQueue.length > 0) {
      const seg = this.synthScheduleQueue[0];
      targetVel = seg.velocityMps;
      echoAmp = seg.echoAmp;
      if (seg.stereoBias !== undefined) {
        bipolarPassBy = true;
        stereoBias = seg.stereoBias;
      }
    }

    const f0 = this.config.carrierHz;
    const carrierAmp = 0.14 * this.config.outputGain;
    const twoPiOverFs = (2 * Math.PI) / fs;

    for (let i = 0; i < this.synthChunkIn.length; i++) {
      this.synthCurrentVelocityMps += (targetVel - this.synthCurrentVelocityMps) * 0.015;
      const dopplerShift = (2 * this.synthCurrentVelocityMps * f0) / SPEED_OF_SOUND_MPS;

      this.synthCarrierPhase += twoPiOverFs * f0;
      if (this.synthCarrierPhase > Math.PI * 2) this.synthCarrierPhase -= Math.PI * 2;

      this.synthEchoPhase += twoPiOverFs * (f0 + dopplerShift);
      if (this.synthEchoPhase > Math.PI * 2) this.synthEchoPhase -= Math.PI * 2;

      this.synthEchoRecedePhase += twoPiOverFs * (f0 - Math.abs(dopplerShift));
      if (this.synthEchoRecedePhase > Math.PI * 2) this.synthEchoRecedePhase -= Math.PI * 2;

      // Simulated loud 950 Hz audible room voice/music clutter (will be attenuated >65 dB by 4th-order Butterworth!)
      this.synthClutterPhase += twoPiOverFs * 950;
      if (this.synthClutterPhase > Math.PI * 2) this.synthClutterPhase -= Math.PI * 2;

      const directWave = carrierAmp * Math.sin(this.synthCarrierPhase);
      let echoWave = echoAmp * Math.sin(this.synthEchoPhase);
      if (bipolarPassBy) {
        // Simultaneous approach + recede components of a hand sweeping across speaker-mic baseline
        echoWave += echoAmp * 0.92 * Math.sin(this.synthEchoRecedePhase);
      }
      const roomSpeechClutter = 0.06 * Math.sin(this.synthClutterPhase);
      const thermalNoise = (Math.random() - 0.5) * 0.00018;

      this.synthChunkIn[i] = directWave + echoWave + roomSpeechClutter + thermalNoise;
    }

    // Filter continuous chunk through exact 4th-order Butterworth Bandpass
    this.bandpass.process(this.synthChunkIn, this.synthChunkFiltered);

    // Shift into 8192-sample ring buffer
    const hop = this.synthChunkFiltered.length;
    this.synthRingBuf.copyWithin(0, hop);
    this.synthRingBuf.set(this.synthChunkFiltered, FFT_SIZE - hop);

    return { stereoBias };
  }

  private startLoop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);

    const tick = () => {
      if (
        this.state !== 'running' &&
        this.state !== 'calibrating' &&
        this.state !== 'sweeping'
      ) {
        return;
      }

      const t0 = performance.now();

      if (this.sourceMode === 'hardware' && this.analyser && this.audioCtx) {
        this.analyser.getFloatTimeDomainData(this.timeDomainBuf);
        this.fft.computeMagnitudeDb(this.timeDomainBuf, this.magDbBuf);

        let stereoAsym = 0;
        if (this.leftAnalyser && this.rightAnalyser) {
          this.leftAnalyser.getFloatTimeDomainData(this.leftBuf);
          this.rightAnalyser.getFloatTimeDomainData(this.rightBuf);
          let lRms = 0;
          let rRms = 0;
          for (let i = 0; i < this.leftBuf.length; i++) {
            lRms += this.leftBuf[i] * this.leftBuf[i];
            rRms += this.rightBuf[i] * this.rightBuf[i];
          }
          const sum = Math.sqrt(lRms) + Math.sqrt(rRms);
          if (sum > 1e-6) {
            stereoAsym = (Math.sqrt(rRms) - Math.sqrt(lRms)) / sum;
          }
        }

        const procMs = performance.now() - t0;
        const { telemetry, gesture } = this.classifier.processSpectrum(
          this.magDbBuf,
          this.audioCtx.sampleRate,
          FFT_SIZE,
          this.config,
          'hardware',
          t0,
          procMs,
          stereoAsym
        );

        this.telemetryListeners.forEach((fn) => fn(telemetry));
        if (gesture && this.state === 'running') {
          this.gestureListeners.forEach((fn) => fn(gesture));
        }
      } else if (this.sourceMode === 'test_bench') {
        const { stereoBias } = this.stepSyntheticPcmChunk(48000);
        this.fft.computeMagnitudeDb(this.synthRingBuf, this.magDbBuf);
        const procMs = performance.now() - t0;
        const { telemetry, gesture } = this.classifier.processSpectrum(
          this.magDbBuf,
          48000,
          FFT_SIZE,
          this.config,
          'test_bench',
          t0,
          procMs,
          stereoBias
        );

        this.telemetryListeners.forEach((fn) => fn(telemetry));
        if (gesture && this.state === 'running') {
          this.gestureListeners.forEach((fn) => fn(gesture));
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  async stop(): Promise<void> {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    if (this.outputGainNode && this.audioCtx) {
      try {
        const now = this.audioCtx.currentTime;
        this.outputGainNode.gain.setValueAtTime(this.outputGainNode.gain.value, now);
        this.outputGainNode.gain.linearRampToValueAtTime(0.0001, now + 0.04);
        await new Promise((r) => setTimeout(r, 45));
      } catch {
        // ignore
      }
    }

    if (this.oscillator) {
      try {
        this.oscillator.stop();
        this.oscillator.disconnect();
      } catch {
        // ignore
      }
      this.oscillator = null;
    }

    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.audioCtx) {
      try {
        await this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }

    this.analyser = null;
    this.leftAnalyser = null;
    this.rightAnalyser = null;
    this.hpfStage1 = null;
    this.hpfStage2 = null;
    this.setState('idle');
  }
}
