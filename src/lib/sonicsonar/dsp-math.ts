import { BiquadCoeffs } from './types';

export const SPEED_OF_SOUND_MPS = 343.2; // Dry air at 20°C

/**
 * Classic acoustic round-trip Doppler shift: Δf = 2 * v * f0 / c
 */
export function velocityToDopplerHz(velocityMps: number, carrierHz: number): number {
  return (2 * velocityMps * carrierHz) / SPEED_OF_SOUND_MPS;
}

/**
 * Inverse Doppler equation: v = Δf * c / (2 * f0)
 */
export function dopplerHzToVelocity(dopplerHz: number, carrierHz: number): number {
  if (carrierHz <= 0) return 0;
  return (dopplerHz * SPEED_OF_SOUND_MPS) / (2 * carrierHz);
}

/**
 * Direct Form II Transposed Biquad Filter section
 */
export class BiquadSection {
  private b0: number;
  private b1: number;
  private b2: number;
  private a1: number;
  private a2: number;
  private z1 = 0;
  private z2 = 0;
  public readonly coeffs: BiquadCoeffs;

  constructor(coeffs: BiquadCoeffs) {
    this.coeffs = coeffs;
    this.b0 = coeffs.b0;
    this.b1 = coeffs.b1;
    this.b2 = coeffs.b2;
    this.a1 = coeffs.a1;
    this.a2 = coeffs.a2;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  processSample(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  processBuffer(input: Float32Array, output: Float32Array): void {
    const len = input.length;
    let z1 = this.z1;
    let z2 = this.z2;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < len; i++) {
      const x = input[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      output[i] = y;
    }
    this.z1 = z1;
    this.z2 = z2;
  }
}

/**
 * Designs a true 4th-order Butterworth Bandpass Cascade:
 * - Two cascaded 2nd-order Butterworth Highpass stages at fLow (>60 dB attenuation below 12 kHz)
 * - Two cascaded 2nd-order Butterworth Lowpass stages at fHigh (clamped safely below Nyquist)
 */
export class ButterworthBandpass4thOrder {
  public readonly sections: BiquadSection[];
  public readonly fLowHz: number;
  public readonly fHighHz: number;

  constructor(sampleRate: number, carrierHz: number, halfBandwidthHz = 1200) {
    const nyquist = sampleRate * 0.5;
    const fLow = Math.max(1000, Math.min(carrierHz - halfBandwidthHz, nyquist * 0.88));
    const fHigh = Math.max(fLow + 400, Math.min(carrierHz + halfBandwidthHz, nyquist * 0.96));
    this.fLowHz = fLow;
    this.fHighHz = fHigh;

    // 4th-order Butterworth pole Q values: 1 / (2 * cos(pi/8)) and 1 / (2 * cos(3*pi/8))
    const q1 = 0.541196100146197;
    const q2 = 1.3065629648763766;

    const hp1 = ButterworthBandpass4thOrder.designHighpass(sampleRate, fLow, q1, 'HPF Stage 1');
    const hp2 = ButterworthBandpass4thOrder.designHighpass(sampleRate, fLow, q2, 'HPF Stage 2');

    // Only include LPF stages when fHigh is meaningfully below Nyquist (< 0.94 * Nyquist)
    if (fHigh < nyquist * 0.94) {
      const lp1 = ButterworthBandpass4thOrder.designLowpass(sampleRate, fHigh, q1, 'LPF Stage 1');
      const lp2 = ButterworthBandpass4thOrder.designLowpass(sampleRate, fHigh, q2, 'LPF Stage 2');
      this.sections = [
        new BiquadSection(hp1),
        new BiquadSection(hp2),
        new BiquadSection(lp1),
        new BiquadSection(lp2),
      ];
    } else {
      this.sections = [new BiquadSection(hp1), new BiquadSection(hp2)];
    }
  }

  static designHighpass(fs: number, fc: number, q: number, label: string): BiquadCoeffs {
    const w0 = (2 * Math.PI * fc) / fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * q);
    const a0 = 1 + alpha;
    return {
      label,
      b0: (1 + cosW0) * 0.5 / a0,
      b1: -(1 + cosW0) / a0,
      b2: (1 + cosW0) * 0.5 / a0,
      a1: (-2 * cosW0) / a0,
      a2: (1 - alpha) / a0,
    };
  }

  static designLowpass(fs: number, fc: number, q: number, label: string): BiquadCoeffs {
    const w0 = (2 * Math.PI * fc) / fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * q);
    const a0 = 1 + alpha;
    return {
      label,
      b0: (1 - cosW0) * 0.5 / a0,
      b1: (1 - cosW0) / a0,
      b2: (1 - cosW0) * 0.5 / a0,
      a1: (-2 * cosW0) / a0,
      a2: (1 - alpha) / a0,
    };
  }

  process(input: Float32Array, output: Float32Array): void {
    if (this.sections.length === 0) {
      output.set(input);
      return;
    }
    this.sections[0].processBuffer(input, output);
    for (let s = 1; s < this.sections.length; s++) {
      this.sections[s].processBuffer(output, output);
    }
  }

  reset(): void {
    for (const s of this.sections) s.reset();
  }

  getCoefficients(): BiquadCoeffs[] {
    return this.sections.map((s) => s.coeffs);
  }
}

/**
 * Zero-allocation Radix-2 Cooley-Tukey FFT with 4-term Blackman-Harris window (-92 dB sidelobe floor).
 * Essential for resolving -70 dBFS hand Doppler echoes just 25-40 Hz away from a -15 dBFS speaker carrier!
 */
export class BlackmanHarrisFFT {
  public readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly window: Float64Array;
  private readonly real: Float64Array;
  private readonly imag: Float64Array;
  private readonly normFactor: number;

  constructor(size = 8192) {
    if ((size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of 2, got ${size}`);
    }
    this.size = size;
    this.bitRev = new Uint32Array(size);
    this.cosTable = new Float64Array(size / 2);
    this.sinTable = new Float64Array(size / 2);
    this.window = new Float64Array(size);
    this.real = new Float64Array(size);
    this.imag = new Float64Array(size);

    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let rev = 0;
      let val = i;
      for (let b = 0; b < bits; b++) {
        rev = (rev << 1) | (val & 1);
        val >>= 1;
      }
      this.bitRev[i] = rev;
    }

    for (let i = 0; i < size / 2; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    // 4-term Blackman-Harris window (Harris 1978): -92 dB sidelobe attenuation
    const a0 = 0.35875;
    const a1 = 0.48829;
    const a2 = 0.14128;
    const a3 = 0.01168;
    let windowSum = 0;
    const denom = size - 1;
    for (let i = 0; i < size; i++) {
      const w =
        a0 -
        a1 * Math.cos((2 * Math.PI * i) / denom) +
        a2 * Math.cos((4 * Math.PI * i) / denom) -
        a3 * Math.cos((6 * Math.PI * i) / denom);
      this.window[i] = w;
      windowSum += w;
    }
    // Single-sided amplitude normalization so a 1.0 peak sine wave reads 0 dBFS
    this.normFactor = 2.0 / windowSum;
  }

  /**
   * Computes windowed magnitude spectrum in dBFS (bins 0 .. size/2) into magDbOut.
   */
  computeMagnitudeDb(timeSamples: Float32Array, magDbOut: Float32Array): void {
    const n = this.size;
    const { bitRev, window, real, imag, cosTable, sinTable, normFactor } = this;

    for (let i = 0; i < n; i++) {
      const idx = bitRev[i];
      real[i] = (timeSamples[idx] || 0) * window[idx];
      imag[i] = 0;
    }

    for (let halfSize = 1; halfSize < n; halfSize <<= 1) {
      const step = halfSize << 1;
      const tableStep = n / step;
      for (let group = 0; group < n; group += step) {
        let tIdx = 0;
        for (let pair = group; pair < group + halfSize; pair++) {
          const match = pair + halfSize;
          const wr = cosTable[tIdx];
          const wi = sinTable[tIdx];
          const tr = wr * real[match] - wi * imag[match];
          const ti = wr * imag[match] + wi * real[match];
          real[match] = real[pair] - tr;
          imag[match] = imag[pair] - ti;
          real[pair] += tr;
          imag[pair] += ti;
          tIdx += tableStep;
        }
      }
    }

    const halfN = n >> 1;
    const outLen = Math.min(magDbOut.length, halfN + 1);
    for (let k = 0; k < outLen; k++) {
      const re = real[k] * normFactor;
      const im = imag[k] * normFactor;
      const magSq = re * re + im * im;
      magDbOut[k] = magSq > 1e-24 ? 10 * Math.log10(magSq) : -120;
    }
  }
}

/**
 * Resamples the narrowband zoom region [carrierHz - spanHz, carrierHz + spanHz]
 * into `numBins` (default 128) using linear bin interpolation for high-precision UI & baseline tracking.
 */
export function extractZoomedSpectrum(
  fullMagDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  carrierHz: number,
  spanHz: number,
  outDb: Float32Array,
  outFreqsHz?: Float32Array
): void {
  const numBins = outDb.length;
  const binWidth = sampleRate / fftSize;
  const maxBin = fullMagDb.length - 1;
  const startFreq = carrierHz - spanHz;
  const stepFreq = (2 * spanHz) / (numBins - 1);

  for (let i = 0; i < numBins; i++) {
    const f = startFreq + i * stepFreq;
    if (outFreqsHz) outFreqsHz[i] = f;
    const exactBin = f / binWidth;
    if (exactBin <= 0) {
      outDb[i] = fullMagDb[0];
    } else if (exactBin >= maxBin) {
      outDb[i] = fullMagDb[maxBin];
    } else {
      const b0 = Math.floor(exactBin);
      const frac = exactBin - b0;
      outDb[i] = fullMagDb[b0] * (1 - frac) + fullMagDb[b0 + 1] * frac;
    }
  }
}
