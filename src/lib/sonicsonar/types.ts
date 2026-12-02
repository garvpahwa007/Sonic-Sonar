export type EngineSourceMode = 'hardware' | 'python_daemon' | 'test_bench';

export type EngineState =
  | 'idle'
  | 'initializing'
  | 'sweeping'
  | 'calibrating'
  | 'running'
  | 'error';

export type GestureType =
  | 'PUSH'
  | 'PULL'
  | 'AIR_TAP'
  | 'SWIPE_NEXT'
  | 'SWIPE_PREV'
  | 'HOLD_TOGGLE';

export interface GestureEvent {
  id: string;
  type: GestureType;
  timestamp: number;
  confidence: number; // 0..1
  peakVelocityMps: number;
  dopplerShiftHz: number;
  snrDb: number;
  source: EngineSourceMode;
}

export interface BiquadCoeffs {
  label: string;
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface FrequencySweepPoint {
  frequencyHz: number;
  carrierDb: number;
  noiseFloorDb: number;
  snrDb: number;
  recommended: boolean;
}

export interface HardwareDiagnostics {
  sampleRate: number;
  nyquistHz: number;
  micLabel: string;
  deviceId: string;
  channelCount: number;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  videoTracksRequested: 0; // Strict camera-free proof
  ultrasonicCapable: boolean;
  warningMessage: string | null;
}

export interface TelemetryFrame {
  timestamp: number;
  frameIndex: number;
  source: EngineSourceMode;
  sampleRate: number;
  fftSize: number;
  binWidthHz: number;
  carrierHz: number;
  carrierPeakDb: number;
  noiseFloorDb: number;
  snrDb: number;
  deadbandHz: number;
  upperBandScoreDb: number;
  lowerBandScoreDb: number;
  dopplerShiftHz: number;
  radialVelocityMps: number; // + toward device, - away
  smoothedDisplacement: number; // integrated continuous motion delta
  stereoAsymmetry: number; // -1..+1 when stereo mic available
  processingTimeMs: number;
  isCalibrated: boolean;
  activeState: 'IDLE' | 'APPROACHING' | 'RECEDING' | 'RECOIL_GUARD' | 'HOLDING';
  // 128 bins spanning [carrierHz - 600 Hz, carrierHz + 600 Hz]
  spectrumDb: Float32Array;
  baselineDb: Float32Array;
  spectrumFreqsHz: Float32Array;
}

export interface EngineConfig {
  carrierHz: number; // default 19500
  outputGain: number; // 0.05..0.95, default 0.55
  sensitivity: number; // 0.2..2.0, default 1.0
  deadbandHz: number; // min deadband around carrier, default 26 Hz
  maxDopplerHz: number; // default 340 Hz (~3.0 m/s)
  recoilGuardMs: number; // default 380 ms
  enableAirTap: boolean; // default true
  continuousControl: boolean; // default true
  selectedMicDeviceId: string;
  pythonWsUrl: string; // default ws://127.0.0.1:8765
}

export type WorkspaceId = 'medical' | 'deck' | 'cad' | 'teleprompter';

export interface CustomActionBinding {
  gesture: GestureType;
  label: string;
  webhookUrl: string;
  osKeyCombo: string;
  enabled: boolean;
}
