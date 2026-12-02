import {
  dopplerHzToVelocity,
  extractZoomedSpectrum,
} from './dsp-math';
import {
  EngineConfig,
  EngineSourceMode,
  GestureEvent,
  GestureType,
  TelemetryFrame,
} from './types';

export const ZOOM_SPECTRUM_BINS = 128;
export const ZOOM_SPAN_HZ = 600; // ±600 Hz around carrier

interface ActiveStroke {
  direction: 'APPROACH' | 'RETREAT' | 'BIPOLAR';
  startTimeMs: number;
  peakUpperDb: number;
  peakLowerDb: number;
  peakVelocityMps: number;
  peakShiftHz: number;
  stereoSum: number;
  frameCount: number;
  reversalFrames: number;
  bipolarFrames: number;
  emittedSustained: boolean;
}

export class DopplerGestureClassifier {
  private baselineZoomDb = new Float32Array(ZOOM_SPECTRUM_BINS).fill(-95);
  private baselineVarZoom = new Float32Array(ZOOM_SPECTRUM_BINS).fill(4);
  private zoomDb = new Float32Array(ZOOM_SPECTRUM_BINS);
  private zoomFreqsHz = new Float32Array(ZOOM_SPECTRUM_BINS);

  private isCalibrated = false;
  private calibrating = false;
  private calibAccumSum = new Float64Array(ZOOM_SPECTRUM_BINS);
  private calibAccumSq = new Float64Array(ZOOM_SPECTRUM_BINS);
  private calibFrames = 0;
  private settleFrames = 0;
  private warmupFrames = 0;

  private frameIndex = 0;
  private smoothedVelocity = 0;
  private smoothedDisplacement = 0;

  private activeStroke: ActiveStroke | null = null;
  private pendingTapCandidate: {
    direction: 'APPROACH' | 'RETREAT';
    endTimeMs: number;
    peakScoreDb: number;
    peakVelocityMps: number;
    peakShiftHz: number;
  } | null = null;

  private lastGestureTimeMs = -1000;
  private lastEmittedDirection: 'APPROACH' | 'RETREAT' | null = null;
  private lastEmittedPeakDb = 0;
  private lastSwipeTimeMs = -1000;
  private hoverStartMs: number | null = null;
  private hoverTriggered = false;

  reset(): void {
    this.baselineZoomDb.fill(-95);
    this.baselineVarZoom.fill(4);
    this.isCalibrated = false;
    this.calibrating = false;
    this.calibFrames = 0;
    this.settleFrames = 0;
    this.warmupFrames = 0;
    this.smoothedVelocity = 0;
    this.smoothedDisplacement = 0;
    this.activeStroke = null;
    this.pendingTapCandidate = null;
    this.lastEmittedDirection = null;
    this.hoverStartMs = null;
    this.hoverTriggered = false;
  }

  beginCalibration(): void {
    this.calibrating = true;
    this.calibAccumSum.fill(0);
    this.calibAccumSq.fill(0);
    this.calibFrames = 0;
  }

  finishCalibration(): boolean {
    this.calibrating = false;
    if (this.calibFrames < 5) return false;
    for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
      const mean = this.calibAccumSum[i] / this.calibFrames;
      const variance = Math.max(
        1.0,
        this.calibAccumSq[i] / this.calibFrames - mean * mean
      );
      this.baselineZoomDb[i] = mean;
      this.baselineVarZoom[i] = variance;
    }
    this.isCalibrated = true;
    this.settleFrames = 20;
    this.warmupFrames = 20;
    return true;
  }

  public getCalibrationFrameCount(): number {
    return this.calibFrames;
  }

  /**
   * Processes one full FFT magnitude frame (in dBFS) and returns rich telemetry + optional classified GestureEvent.
   */
  processSpectrum(
    fullMagDb: Float32Array,
    sampleRate: number,
    fftSize: number,
    config: EngineConfig,
    source: EngineSourceMode,
    nowMs: number,
    processingTimeMs: number,
    stereoAsymmetry = 0
  ): { telemetry: TelemetryFrame; gesture: GestureEvent | null } {
    this.frameIndex++;
    const binWidthHz = sampleRate / fftSize;

    // Extract 128-bin narrowband zoomed spectrum [f0 - 600 Hz, f0 + 600 Hz]
    extractZoomedSpectrum(
      fullMagDb,
      sampleRate,
      fftSize,
      config.carrierHz,
      ZOOM_SPAN_HZ,
      this.zoomDb,
      this.zoomFreqsHz
    );

    const zoomStepHz = (2 * ZOOM_SPAN_HZ) / (ZOOM_SPECTRUM_BINS - 1);
    const centerIdx = Math.round(ZOOM_SPAN_HZ / zoomStepHz);

    // Locate carrier peak within ±3 zoom bins (~±28 Hz)
    let carrierPeakDb = -120;
    let peakIdx = centerIdx;
    for (
      let i = Math.max(0, centerIdx - 3);
      i <= Math.min(ZOOM_SPECTRUM_BINS - 1, centerIdx + 3);
      i++
    ) {
      if (this.zoomDb[i] > carrierPeakDb) {
        carrierPeakDb = this.zoomDb[i];
        peakIdx = i;
      }
    }

    // Measure outer guard-band noise floor ([f0 - 580..-430] & [f0 + 430..+580])
    let noiseSum = 0;
    let noiseCount = 0;
    for (let i = 2; i < 18; i++) {
      noiseSum += this.zoomDb[i] + this.zoomDb[ZOOM_SPECTRUM_BINS - 1 - i];
      noiseCount += 2;
    }
    const noiseFloorDb = noiseCount > 0 ? noiseSum / noiseCount : -100;
    const snrDb = Math.max(0, carrierPeakDb - noiseFloorDb);

    // Wait ~12 frames (~200 ms) for 8192-sample audio buffer & oscillator ramp to reach steady state
    if (this.settleFrames < 12) {
      this.settleFrames++;
    } else if (this.calibrating) {
      for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
        const val = this.zoomDb[i];
        this.calibAccumSum[i] += val;
        this.calibAccumSq[i] += val * val;
      }
      this.calibFrames++;
    } else if (this.warmupFrames < 14) {
      const alpha = this.warmupFrames === 0 ? 1.0 : 0.25;
      for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
        this.baselineZoomDb[i] =
          (1 - alpha) * this.baselineZoomDb[i] + alpha * this.zoomDb[i];
      }
      this.warmupFrames++;
      if (this.warmupFrames === 14) {
        this.isCalibrated = true;
      }
    }

    // Dynamic deadband around carrier skirt
    let dynamicDeadbandBins = Math.ceil(config.deadbandHz / zoomStepHz);
    for (let offset = 1; offset <= 7; offset++) {
      const leftBase = this.baselineZoomDb[Math.max(0, peakIdx - offset)];
      const rightBase =
        this.baselineZoomDb[Math.min(ZOOM_SPECTRUM_BINS - 1, peakIdx + offset)];
      if (Math.max(leftBase, rightBase) > carrierPeakDb - 20) {
        dynamicDeadbandBins = Math.max(dynamicDeadbandBins, offset + 1);
      }
    }
    dynamicDeadbandBins = Math.min(6, Math.max(3, dynamicDeadbandBins));
    const effectiveDeadbandHz = dynamicDeadbandBins * zoomStepHz;

    const maxShiftBins = Math.min(
      centerIdx - 2,
      Math.ceil(config.maxDopplerHz / zoomStepHz)
    );

    const marginDb = 3.2 / Math.max(0.35, config.sensitivity);
    let upperTop1 = 0;
    let upperTop2 = 0;
    let upperTop3 = 0;
    let lowerTop1 = 0;
    let lowerTop2 = 0;
    let lowerTop3 = 0;

    let weightedShiftSum = 0;
    let weightTotal = 0;

    if (this.isCalibrated) {
      // Lower Doppler Sideband (Receding: negative Δf)
      for (let b = peakIdx - maxShiftBins; b <= peakIdx - dynamicDeadbandBins; b++) {
        if (b < 0) continue;
        const stdMargin = Math.sqrt(this.baselineVarZoom[b]) * 1.1;
        const excess = this.zoomDb[b] - (this.baselineZoomDb[b] + marginDb + stdMargin);
        if (excess > 0) {
          if (excess > lowerTop1) {
            lowerTop3 = lowerTop2;
            lowerTop2 = lowerTop1;
            lowerTop1 = excess;
          } else if (excess > lowerTop2) {
            lowerTop3 = lowerTop2;
            lowerTop2 = excess;
          } else if (excess > lowerTop3) {
            lowerTop3 = excess;
          }
          const linWeight = Math.pow(10, excess * 0.1);
          const shiftHz = (b - peakIdx) * zoomStepHz;
          weightedShiftSum += shiftHz * linWeight;
          weightTotal += linWeight;
        }
      }

      // Upper Doppler Sideband (Approaching: positive Δf)
      for (let b = peakIdx + dynamicDeadbandBins; b <= peakIdx + maxShiftBins; b++) {
        if (b >= ZOOM_SPECTRUM_BINS) continue;
        const stdMargin = Math.sqrt(this.baselineVarZoom[b]) * 1.1;
        const excess = this.zoomDb[b] - (this.baselineZoomDb[b] + marginDb + stdMargin);
        if (excess > 0) {
          if (excess > upperTop1) {
            upperTop3 = upperTop2;
            upperTop2 = upperTop1;
            upperTop1 = excess;
          } else if (excess > upperTop2) {
            upperTop3 = upperTop2;
            upperTop2 = excess;
          } else if (excess > upperTop3) {
            upperTop3 = excess;
          }
          const linWeight = Math.pow(10, excess * 0.1);
          const shiftHz = (b - peakIdx) * zoomStepHz;
          weightedShiftSum += shiftHz * linWeight;
          weightTotal += linWeight;
        }
      }
    }

    const upperBandScoreDb = upperTop1 * 0.5 + upperTop2 * 0.3 + upperTop3 * 0.2;
    const lowerBandScoreDb = lowerTop1 * 0.5 + lowerTop2 * 0.3 + lowerTop3 * 0.2;

    // Gentle stationary baseline adaptation ONLY when bands are quiet
    if (
      this.isCalibrated &&
      !this.calibrating &&
      upperBandScoreDb < 1.2 &&
      lowerBandScoreDb < 1.2
    ) {
      const slowAlpha = 0.008;
      for (let i = 0; i < ZOOM_SPECTRUM_BINS; i++) {
        const diff = this.zoomDb[i] - this.baselineZoomDb[i];
        if (diff < 4.5) {
          this.baselineZoomDb[i] += slowAlpha * diff;
        }
      }
    }

    const rawDopplerShiftHz = weightTotal > 1.2 ? weightedShiftSum / weightTotal : 0;
    const rawVelocityMps = dopplerHzToVelocity(rawDopplerShiftHz, config.carrierHz);

    const maxScore = Math.max(upperBandScoreDb, lowerBandScoreDb);
    if (maxScore > 2.5) {
      this.smoothedVelocity = 0.42 * rawVelocityMps + 0.58 * this.smoothedVelocity;
      this.smoothedDisplacement += this.smoothedVelocity * 0.016;
    } else {
      this.smoothedVelocity *= 0.72;
      if (Math.abs(this.smoothedVelocity) < 0.01) this.smoothedVelocity = 0;
    }

    const onsetThresholdDb = 7.2 / Math.max(0.35, config.sensitivity);
    const releaseThresholdDb = onsetThresholdDb * 0.48;
    const diffDb = upperBandScoreDb - lowerBandScoreDb;
    const bothBalanced =
      upperBandScoreDb >= onsetThresholdDb * 1.1 &&
      lowerBandScoreDb >= onsetThresholdDb * 1.1 &&
      Math.abs(diffDb) < 5.0;

    let emittedGesture: GestureEvent | null = null;

    if (this.isCalibrated) {
      // Resolve expired pending tap candidate into clean PUSH or PULL
      if (
        this.pendingTapCandidate &&
        nowMs - this.pendingTapCandidate.endTimeMs > 165
      ) {
        const cand = this.pendingTapCandidate;
        this.pendingTapCandidate = null;
        const gType: GestureType = cand.direction === 'APPROACH' ? 'PUSH' : 'PULL';
        emittedGesture = this.createGestureEvent(
          gType,
          nowMs,
          cand.peakScoreDb,
          onsetThresholdDb,
          cand.peakVelocityMps,
          cand.peakShiftHz,
          snrDb,
          source
        );
        this.lastGestureTimeMs = nowMs;
        this.lastEmittedDirection = cand.direction;
        this.lastEmittedPeakDb = cand.peakScoreDb;
      }

      const inRecoilGuard =
        this.lastEmittedDirection !== null &&
        nowMs - this.lastGestureTimeMs < config.recoilGuardMs;

      // Sustained near-field hover detection (>820 ms continuous moderate hover)
      if (maxScore > onsetThresholdDb * 0.65 && maxScore < onsetThresholdDb * 2.5) {
        if (this.hoverStartMs === null) {
          this.hoverStartMs = nowMs;
          this.hoverTriggered = false;
        } else if (
          !this.hoverTriggered &&
          nowMs - this.hoverStartMs > 820 &&
          nowMs - this.lastGestureTimeMs > 650
        ) {
          this.hoverTriggered = true;
          this.activeStroke = null;
          this.pendingTapCandidate = null;
          emittedGesture = this.createGestureEvent(
            'HOLD_TOGGLE',
            nowMs,
            maxScore,
            onsetThresholdDb,
            this.smoothedVelocity,
            rawDopplerShiftHz,
            snrDb,
            source
          );
          this.lastGestureTimeMs = nowMs;
        }
      } else if (maxScore < releaseThresholdDb) {
        this.hoverStartMs = null;
        this.hoverTriggered = false;
      }

      if (!this.activeStroke) {
        if (
          maxScore >= onsetThresholdDb &&
          snrDb >= 8 &&
          nowMs - this.lastGestureTimeMs > 220
        ) {
          let dir: 'APPROACH' | 'RETREAT' | 'BIPOLAR';
          if (bothBalanced) {
            dir = 'BIPOLAR';
          } else if (diffDb >= 4.5) {
            dir = 'APPROACH';
          } else if (diffDb <= -4.5) {
            dir = 'RETREAT';
          } else {
            dir = diffDb >= 0 ? 'APPROACH' : 'RETREAT';
          }

          const isOppositeReturn =
            inRecoilGuard &&
            ((this.lastEmittedDirection === 'APPROACH' && dir === 'RETREAT') ||
              (this.lastEmittedDirection === 'RETREAT' && dir === 'APPROACH')) &&
            maxScore < this.lastEmittedPeakDb * 0.88;

          if (!isOppositeReturn) {
            this.activeStroke = {
              direction: dir,
              startTimeMs: nowMs,
              peakUpperDb: upperBandScoreDb,
              peakLowerDb: lowerBandScoreDb,
              peakVelocityMps: rawVelocityMps,
              peakShiftHz: rawDopplerShiftHz,
              stereoSum: stereoAsymmetry,
              frameCount: 1,
              reversalFrames: 0,
              bipolarFrames: bothBalanced ? 1 : 0,
              emittedSustained: false,
            };
          }
        }
      } else {
        const stroke = this.activeStroke;
        stroke.frameCount++;
        stroke.peakUpperDb = Math.max(stroke.peakUpperDb, upperBandScoreDb);
        stroke.peakLowerDb = Math.max(stroke.peakLowerDb, lowerBandScoreDb);
        stroke.stereoSum += stereoAsymmetry;
        if (Math.abs(rawVelocityMps) > Math.abs(stroke.peakVelocityMps)) {
          stroke.peakVelocityMps = rawVelocityMps;
          stroke.peakShiftHz = rawDopplerShiftHz;
        }

        const strokeAgeMs = nowMs - stroke.startTimeMs;
        if (bothBalanced) {
          stroke.bipolarFrames++;
          if (stroke.bipolarFrames >= 2) {
            stroke.direction = 'BIPOLAR';
          }
        }

        // Direct apex reversal detection for crisp continuous AIR_TAP
        if (
          config.enableAirTap &&
          stroke.direction === 'APPROACH' &&
          !stroke.emittedSustained &&
          strokeAgeMs >= 35 &&
          strokeAgeMs <= 265 &&
          diffDb <= -5.0 &&
          lowerBandScoreDb >= onsetThresholdDb
        ) {
          stroke.reversalFrames++;
        } else {
          stroke.reversalFrames = 0;
        }

        if (
          config.enableAirTap &&
          stroke.reversalFrames >= 3 &&
          stroke.peakLowerDb >= stroke.peakUpperDb * 0.52
        ) {
          const tapPeakDb = Math.max(stroke.peakUpperDb, stroke.peakLowerDb);
          this.pendingTapCandidate = null;
          this.activeStroke = null;
          emittedGesture = this.createGestureEvent(
            'AIR_TAP',
            nowMs,
            tapPeakDb,
            onsetThresholdDb,
            stroke.peakVelocityMps,
            stroke.peakShiftHz,
            snrDb,
            source
          );
          this.lastGestureTimeMs = nowMs;
          this.lastEmittedDirection = null;
        } else if (
          config.enableAirTap &&
          this.pendingTapCandidate &&
          this.pendingTapCandidate.direction === 'APPROACH' &&
          stroke.direction === 'RETREAT' &&
          stroke.frameCount >= 2 &&
          stroke.peakLowerDb >= this.pendingTapCandidate.peakScoreDb * 0.55
        ) {
          const tapPeakDb = Math.max(
            this.pendingTapCandidate.peakScoreDb,
            stroke.peakLowerDb
          );
          this.pendingTapCandidate = null;
          this.activeStroke = null;
          emittedGesture = this.createGestureEvent(
            'AIR_TAP',
            nowMs,
            tapPeakDb,
            onsetThresholdDb,
            stroke.peakVelocityMps,
            stroke.peakShiftHz,
            snrDb,
            source
          );
          this.lastGestureTimeMs = nowMs;
          this.lastEmittedDirection = null;
        } else if (
          !stroke.emittedSustained &&
          strokeAgeMs >= 225 &&
          stroke.frameCount >= 5 &&
          stroke.reversalFrames === 0 &&
          nowMs - this.lastGestureTimeMs > 260
        ) {
          stroke.emittedSustained = true;
          this.pendingTapCandidate = null;
          const gType = this.resolveStrokeGesture(stroke, nowMs);
          const peakDb = Math.max(stroke.peakUpperDb, stroke.peakLowerDb);
          emittedGesture = this.createGestureEvent(
            gType,
            nowMs,
            peakDb,
            onsetThresholdDb,
            stroke.peakVelocityMps,
            stroke.peakShiftHz,
            snrDb,
            source
          );
          this.lastGestureTimeMs = nowMs;
          this.lastEmittedDirection =
            stroke.direction === 'BIPOLAR' ? null : stroke.direction;
          this.lastEmittedPeakDb = peakDb;
        } else if (maxScore < releaseThresholdDb) {
          this.activeStroke = null;
          if (!stroke.emittedSustained && stroke.frameCount >= 2 && strokeAgeMs >= 32) {
            const peakDb = Math.max(stroke.peakUpperDb, stroke.peakLowerDb);
            if (
              config.enableAirTap &&
              stroke.direction === 'APPROACH' &&
              strokeAgeMs < 225 &&
              nowMs - this.lastGestureTimeMs > 240
            ) {
              this.pendingTapCandidate = {
                direction: 'APPROACH',
                endTimeMs: nowMs,
                peakScoreDb: peakDb,
                peakVelocityMps: stroke.peakVelocityMps,
                peakShiftHz: stroke.peakShiftHz,
              };
            } else if (nowMs - this.lastGestureTimeMs > 240) {
              const gType = this.resolveStrokeGesture(stroke, nowMs);
              emittedGesture = this.createGestureEvent(
                gType,
                nowMs,
                peakDb,
                onsetThresholdDb,
                stroke.peakVelocityMps,
                stroke.peakShiftHz,
                snrDb,
                source
              );
              this.lastGestureTimeMs = nowMs;
              this.lastEmittedDirection =
                stroke.direction === 'BIPOLAR' ? null : stroke.direction;
              this.lastEmittedPeakDb = peakDb;
            }
          }
        }
      }
    }

    let activeState: TelemetryFrame['activeState'] = 'IDLE';
    if (this.hoverTriggered) {
      activeState = 'HOLDING';
    } else if (this.activeStroke?.direction === 'APPROACH') {
      activeState = 'APPROACHING';
    } else if (this.activeStroke?.direction === 'RETREAT') {
      activeState = 'RECEDING';
    } else if (
      this.lastEmittedDirection !== null &&
      nowMs - this.lastGestureTimeMs < config.recoilGuardMs
    ) {
      activeState = 'RECOIL_GUARD';
    }

    const telemetry: TelemetryFrame = {
      timestamp: nowMs,
      frameIndex: this.frameIndex,
      source,
      sampleRate,
      fftSize,
      binWidthHz,
      carrierHz: config.carrierHz,
      carrierPeakDb,
      noiseFloorDb,
      snrDb,
      deadbandHz: effectiveDeadbandHz,
      upperBandScoreDb,
      lowerBandScoreDb,
      dopplerShiftHz: rawDopplerShiftHz,
      radialVelocityMps: this.smoothedVelocity,
      smoothedDisplacement: this.smoothedDisplacement,
      stereoAsymmetry,
      processingTimeMs,
      isCalibrated: this.isCalibrated,
      activeState,
      spectrumDb: new Float32Array(this.zoomDb),
      baselineDb: new Float32Array(this.baselineZoomDb),
      spectrumFreqsHz: new Float32Array(this.zoomFreqsHz),
    };

    return { telemetry, gesture: emittedGesture };
  }

  private resolveStrokeGesture(stroke: ActiveStroke, nowMs: number): GestureType {
    if (stroke.direction === 'BIPOLAR') {
      const avgStereo = stroke.stereoSum / Math.max(1, stroke.frameCount);
      if (avgStereo < -0.14) {
        this.lastSwipeTimeMs = nowMs;
        return 'SWIPE_PREV';
      }
      if (avgStereo > 0.14) {
        this.lastSwipeTimeMs = nowMs;
        return 'SWIPE_NEXT';
      }
      if (nowMs - this.lastSwipeTimeMs < 620) {
        this.lastSwipeTimeMs = -1000;
        return 'SWIPE_PREV';
      }
      this.lastSwipeTimeMs = nowMs;
      return 'SWIPE_NEXT';
    }
    return stroke.direction === 'APPROACH' ? 'PUSH' : 'PULL';
  }

  private createGestureEvent(
    type: GestureType,
    timestamp: number,
    peakScoreDb: number,
    thresholdDb: number,
    peakVelocityMps: number,
    dopplerShiftHz: number,
    snrDb: number,
    source: EngineSourceMode
  ): GestureEvent {
    const ratio = peakScoreDb / Math.max(1, thresholdDb);
    const confidence = Math.min(
      0.99,
      Math.max(0.55, 0.52 + Math.tanh((ratio - 1) * 0.9) * 0.47)
    );
    return {
      id: `${Math.round(timestamp)}-${Math.random().toString(36).slice(2, 7)}`,
      type,
      timestamp,
      confidence,
      peakVelocityMps,
      dopplerShiftHz,
      snrDb,
      source,
    };
  }
}
