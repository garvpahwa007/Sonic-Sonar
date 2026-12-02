#!/usr/bin/env python3
"""
SonicSonar Native DSP Daemon & OS Controller
=============================================
Full-duplex <10ms ultrasonic Doppler gesture recognition engine using:
  - 48 kHz continuous sine carrier emission + raw mic capture (sounddevice)
  - 4th-order Butterworth SOS bandpass filter (scipy.signal.butter + sosfilt)
  - 8192-point 4-term Blackman-Harris STFT (-92 dB sidelobe floor)
  - Adaptive per-bin baseline & dual-threshold hysteresis with recoil suppression
  - Live WebSocket telemetry stream (ws://127.0.0.1:8765) for SonicSonar Web Studio
  - Optional OS-wide touchless keyboard/media control (--os-control)

Usage:
  pip install -r requirements.txt
  python sonicsonar_daemon.py --os-control
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import platform
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

import numpy as np
from scipy.signal import butter, sosfilt, sosfilt_zi

SPEED_OF_SOUND_MPS = 343.2
ZOOM_BINS = 128
ZOOM_SPAN_HZ = 600.0


def blackman_harris_4term(n: int) -> np.ndarray:
    """4-term Blackman-Harris window (-92 dB sidelobes)."""
    idx = np.arange(n, dtype=np.float64)
    denom = max(1, n - 1)
    return (
        0.35875
        - 0.48829 * np.cos(2.0 * np.pi * idx / denom)
        + 0.14128 * np.cos(4.0 * np.pi * idx / denom)
        - 0.01168 * np.cos(6.0 * np.pi * idx / denom)
    )


def velocity_to_doppler_hz(velocity_mps: float, carrier_hz: float) -> float:
    return (2.0 * velocity_mps * carrier_hz) / SPEED_OF_SOUND_MPS


def doppler_hz_to_velocity(doppler_hz: float, carrier_hz: float) -> float:
    if carrier_hz <= 0:
        return 0.0
    return (doppler_hz * SPEED_OF_SOUND_MPS) / (2.0 * carrier_hz)


@dataclass
class DSPConfig:
    sample_rate: int = 48000
    fft_size: int = 8192
    hop_size: int = 512
    carrier_hz: float = 19500.0
    output_gain: float = 0.45
    sensitivity: float = 1.0
    deadband_hz: float = 26.0
    max_doppler_hz: float = 340.0
    recoil_guard_ms: float = 380.0
    enable_air_tap: bool = True


@dataclass
class StrokeState:
    direction: str  # 'APPROACH' | 'RETREAT' | 'BIPOLAR'
    start_ms: float
    peak_upper_db: float
    peak_lower_db: float
    peak_vel_mps: float
    peak_shift_hz: float
    frames: int = 1
    reversal_frames: int = 0
    bipolar_frames: int = 0
    emitted_sustained: bool = False


class UltrasonicDopplerProcessor:
    """Core SciPy/NumPy stateful ultrasonic Doppler DSP pipeline."""

    def __init__(self, config: Optional[DSPConfig] = None) -> None:
        self.cfg = config or DSPConfig()
        self.window = blackman_harris_4term(self.cfg.fft_size)
        self.norm_factor = 2.0 / float(np.sum(self.window))
        self.ring_buf = np.zeros(self.cfg.fft_size, dtype=np.float64)
        self._design_filter()
        self.reset_classifier()

    def _design_filter(self) -> None:
        nyq = 0.5 * self.cfg.sample_rate
        f_low = max(1000.0, min(self.cfg.carrier_hz - 1300.0, nyq * 0.86))
        f_high = max(f_low + 400.0, min(self.cfg.carrier_hz + 1300.0, nyq * 0.95))
        self.sos = butter(4, [f_low, f_high], btype="bandpass", fs=self.cfg.sample_rate, output="sos")
        self.sos_zi = sosfilt_zi(self.sos) * 0.0

    def reset_classifier(self) -> None:
        self.baseline_db = np.full(ZOOM_BINS, -95.0, dtype=np.float64)
        self.baseline_var = np.full(ZOOM_BINS, 4.0, dtype=np.float64)
        self.samples_ingested = 0
        self.warmup_frames = 0
        self.is_calibrated = False
        self.calibrating = False
        self.calib_frames: List[np.ndarray] = []
        self.frame_index = 0
        self.smoothed_vel = 0.0
        self.smoothed_disp = 0.0
        self.active_stroke: Optional[StrokeState] = None
        self.pending_tap: Optional[Tuple[str, float, float, float, float]] = None
        self.last_gesture_ms = -1000.0
        self.last_dir: Optional[str] = None
        self.last_peak_db = 0.0
        self.last_swipe_ms = -1000.0

    def update_config(self, partial: Dict) -> None:
        carrier_changed = False
        if "carrierHz" in partial and float(partial["carrierHz"]) != self.cfg.carrier_hz:
            self.cfg.carrier_hz = float(partial["carrierHz"])
            carrier_changed = True
        if "outputGain" in partial:
            self.cfg.output_gain = float(partial["outputGain"])
        if "sensitivity" in partial:
            self.cfg.sensitivity = float(partial["sensitivity"])
        if "recoilGuardMs" in partial:
            self.cfg.recoil_guard_ms = float(partial["recoilGuardMs"])
        if "enableAirTap" in partial:
            self.cfg.enable_air_tap = bool(partial["enableAirTap"])
        if carrier_changed:
            self._design_filter()
            self.reset_classifier()

    def begin_calibration(self) -> None:
        self.calibrating = True
        self.calib_frames = []

    def finish_calibration(self) -> bool:
        self.calibrating = False
        if len(self.calib_frames) < 4:
            return False
        stack = np.vstack(self.calib_frames)
        self.baseline_db = np.mean(stack, axis=0)
        self.baseline_var = np.maximum(1.0, np.var(stack, axis=0))
        self.is_calibrated = True
        self.warmup_frames = 20
        return True

    def process_chunk(
        self, pcm_chunk: np.ndarray, now_ms: Optional[float] = None
    ) -> Tuple[Dict, Optional[Dict]]:
        t_start = time.perf_counter()
        if now_ms is None:
            now_ms = time.monotonic() * 1000.0

        # 1. Stateful 4th-order Butterworth Bandpass SOS filter
        filtered, self.sos_zi = sosfilt(self.sos, pcm_chunk.astype(np.float64), zi=self.sos_zi)

        # 2. Update sliding 8192-sample ring buffer
        hop = len(filtered)
        self.samples_ingested += hop
        if hop >= self.cfg.fft_size:
            self.ring_buf[:] = filtered[-self.cfg.fft_size :]
        else:
            self.ring_buf[:-hop] = self.ring_buf[hop:]
            self.ring_buf[-hop:] = filtered

        buffer_full = self.samples_ingested >= self.cfg.fft_size + 1024

        # 3. 8192-point 4-term Blackman-Harris RFFT
        spectrum = np.fft.rfft(self.ring_buf * self.window) * self.norm_factor
        mag_sq = np.real(spectrum) ** 2 + np.imag(spectrum) ** 2
        mag_db = np.where(mag_sq > 1e-24, 10.0 * np.log10(np.maximum(mag_sq, 1e-24)), -120.0)

        # 4. Interpolate 128-bin narrowband zoom [f0 - 600 Hz, f0 + 600 Hz]
        bin_width = self.cfg.sample_rate / self.cfg.fft_size
        zoom_freqs = np.linspace(
            self.cfg.carrier_hz - ZOOM_SPAN_HZ,
            self.cfg.carrier_hz + ZOOM_SPAN_HZ,
            ZOOM_BINS,
        )
        zoom_db = np.interp(zoom_freqs / bin_width, np.arange(len(mag_db)), mag_db)

        zoom_step = (2.0 * ZOOM_SPAN_HZ) / (ZOOM_BINS - 1)
        center_idx = int(round(ZOOM_SPAN_HZ / zoom_step))

        lo_p = max(0, center_idx - 3)
        hi_p = min(ZOOM_BINS, center_idx + 4)
        peak_idx = lo_p + int(np.argmax(zoom_db[lo_p:hi_p]))
        carrier_peak_db = float(zoom_db[peak_idx])

        noise_floor_db = float(0.5 * (np.mean(zoom_db[2:18]) + np.mean(zoom_db[-18:-2])))
        snr_db = max(0.0, carrier_peak_db - noise_floor_db)

        # Baseline update ONLY once full 8192-sample window is filled with steady signal
        if buffer_full:
            if self.calibrating:
                self.calib_frames.append(zoom_db.copy())
            elif self.warmup_frames < 12:
                alpha = 1.0 if self.warmup_frames == 0 else 0.25
                self.baseline_db = (1.0 - alpha) * self.baseline_db + alpha * zoom_db
                self.warmup_frames += 1
                if self.warmup_frames == 12:
                    self.is_calibrated = True

        # Dynamic deadband
        deadband_bins = max(3, int(math.ceil(self.cfg.deadband_hz / zoom_step)))
        for off in range(1, 7):
            l_b = self.baseline_db[max(0, peak_idx - off)]
            r_b = self.baseline_db[min(ZOOM_BINS - 1, peak_idx + off)]
            if max(l_b, r_b) > carrier_peak_db - 20.0:
                deadband_bins = max(deadband_bins, off + 1)
        deadband_bins = min(6, deadband_bins)
        effective_deadband_hz = deadband_bins * zoom_step

        max_shift_bins = min(center_idx - 2, int(math.ceil(self.cfg.max_doppler_hz / zoom_step)))
        margin_db = 3.2 / max(0.35, self.cfg.sensitivity)
        thresh_curve = self.baseline_db + margin_db + np.sqrt(self.baseline_var) * 1.1
        excess_all = np.maximum(0.0, zoom_db - thresh_curve) if self.is_calibrated else np.zeros_like(zoom_db)

        lower_slice = excess_all[max(0, peak_idx - max_shift_bins) : max(0, peak_idx - deadband_bins + 1)]
        upper_slice = excess_all[min(ZOOM_BINS, peak_idx + deadband_bins) : min(ZOOM_BINS, peak_idx + max_shift_bins + 1)]

        def top3_score(arr: np.ndarray) -> float:
            if len(arr) == 0:
                return 0.0
            s = np.sort(arr)[::-1]
            t1 = float(s[0]) if len(s) > 0 else 0.0
            t2 = float(s[1]) if len(s) > 1 else 0.0
            t3 = float(s[2]) if len(s) > 2 else 0.0
            return 0.5 * t1 + 0.3 * t2 + 0.2 * t3

        lower_score_db = top3_score(lower_slice)
        upper_score_db = top3_score(upper_slice)

        if self.is_calibrated and not self.calibrating and upper_score_db < 1.2 and lower_score_db < 1.2:
            diff = zoom_db - self.baseline_db
            mask = diff < 4.5
            self.baseline_db[mask] += 0.008 * diff[mask]

        # Power-weighted Doppler shift centroid
        active_indices = np.concatenate(
            [
                np.arange(max(0, peak_idx - max_shift_bins), max(0, peak_idx - deadband_bins + 1)),
                np.arange(min(ZOOM_BINS, peak_idx + deadband_bins), min(ZOOM_BINS, peak_idx + max_shift_bins + 1)),
            ]
        )
        ex_vals = excess_all[active_indices]
        pos_mask = ex_vals > 0.0
        if np.any(pos_mask):
            weights = 10.0 ** (0.1 * ex_vals[pos_mask])
            shifts = (active_indices[pos_mask] - peak_idx) * zoom_step
            w_sum = float(np.sum(weights))
            raw_shift_hz = float(np.sum(shifts * weights) / w_sum) if w_sum > 1.2 else 0.0
        else:
            raw_shift_hz = 0.0

        raw_vel = doppler_hz_to_velocity(raw_shift_hz, self.cfg.carrier_hz)
        max_score = max(upper_score_db, lower_score_db)
        if max_score > 2.5:
            self.smoothed_vel = 0.42 * raw_vel + 0.58 * self.smoothed_vel
            self.smoothed_disp += self.smoothed_vel * (hop / self.cfg.sample_rate)
        else:
            self.smoothed_vel *= 0.72
            if abs(self.smoothed_vel) < 0.01:
                self.smoothed_vel = 0.0

        onset_db = 7.2 / max(0.35, self.cfg.sensitivity)
        release_db = onset_db * 0.48
        gesture_evt: Optional[Dict] = None

        # Relative dB sideband dominance (fixes step-modulation splatter!)
        diff_db = upper_score_db - lower_score_db
        both_balanced = (
            upper_score_db >= onset_db * 1.1
            and lower_score_db >= onset_db * 1.1
            and abs(diff_db) < 5.0
        )

        if self.is_calibrated:
            if self.pending_tap is not None and (now_ms - self.pending_tap[1]) > 165.0:
                p_dir, _, p_db, p_vel, p_sh = self.pending_tap
                self.pending_tap = None
                g_type = "PUSH" if p_dir == "APPROACH" else "PULL"
                gesture_evt = self._make_event(g_type, now_ms, p_db, onset_db, p_vel, p_sh, snr_db)
                self.last_gesture_ms = now_ms
                self.last_dir = p_dir
                self.last_peak_db = p_db

            in_recoil = (
                self.last_dir is not None
                and (now_ms - self.last_gesture_ms) < self.cfg.recoil_guard_ms
            )

            if self.active_stroke is None:
                if max_score >= onset_db and snr_db >= 8.0 and (now_ms - self.last_gesture_ms) > 220.0:
                    if both_balanced:
                        d = "BIPOLAR"
                    elif diff_db >= 4.5:
                        d = "APPROACH"
                    elif diff_db <= -4.5:
                        d = "RETREAT"
                    else:
                        d = "APPROACH" if diff_db >= 0 else "RETREAT"

                    opposite_recoil = (
                        in_recoil
                        and (
                            (self.last_dir == "APPROACH" and d == "RETREAT")
                            or (self.last_dir == "RETREAT" and d == "APPROACH")
                        )
                        and max_score < self.last_peak_db * 0.88
                    )
                    if not opposite_recoil:
                        self.active_stroke = StrokeState(
                            direction=d,
                            start_ms=now_ms,
                            peak_upper_db=upper_score_db,
                            peak_lower_db=lower_score_db,
                            peak_vel_mps=raw_vel,
                            peak_shift_hz=raw_shift_hz,
                            bipolar_frames=1 if both_balanced else 0,
                        )
            else:
                st = self.active_stroke
                st.frames += 1
                st.peak_upper_db = max(st.peak_upper_db, upper_score_db)
                st.peak_lower_db = max(st.peak_lower_db, lower_score_db)
                if abs(raw_vel) > abs(st.peak_vel_mps):
                    st.peak_vel_mps = raw_vel
                    st.peak_shift_hz = raw_shift_hz

                age_ms = now_ms - st.start_ms
                if both_balanced:
                    st.bipolar_frames += 1
                    if st.bipolar_frames >= 3 and st.direction != "APPROACH":
                        st.direction = "BIPOLAR"

                # Direct apex reversal detection for crisp continuous AIR_TAP (Approach -> Retreat without zero-energy gap)
                if (
                    self.cfg.enable_air_tap
                    and st.direction == "APPROACH"
                    and not st.emitted_sustained
                    and 35.0 <= age_ms <= 260.0
                    and diff_db <= -5.0
                    and lower_score_db >= onset_db
                ):
                    st.reversal_frames += 1
                else:
                    st.reversal_frames = 0

                if (
                    self.cfg.enable_air_tap
                    and st.reversal_frames >= 3
                    and st.peak_lower_db >= st.peak_upper_db * 0.52
                ):
                    tap_db = max(st.peak_upper_db, st.peak_lower_db)
                    self.pending_tap = None
                    self.active_stroke = None
                    gesture_evt = self._make_event(
                        "AIR_TAP", now_ms, tap_db, onset_db, st.peak_vel_mps, st.peak_shift_hz, snr_db
                    )
                    self.last_gesture_ms = now_ms
                    self.last_dir = None
                elif (
                    self.cfg.enable_air_tap
                    and self.pending_tap is not None
                    and self.pending_tap[0] == "APPROACH"
                    and st.direction == "RETREAT"
                    and st.frames >= 2
                    and st.peak_lower_db >= self.pending_tap[2] * 0.55
                ):
                    tap_db = max(self.pending_tap[2], st.peak_lower_db)
                    self.pending_tap = None
                    self.active_stroke = None
                    gesture_evt = self._make_event(
                        "AIR_TAP", now_ms, tap_db, onset_db, st.peak_vel_mps, st.peak_shift_hz, snr_db
                    )
                    self.last_gesture_ms = now_ms
                    self.last_dir = None
                elif (
                    not st.emitted_sustained
                    and age_ms >= 225.0
                    and st.frames >= 5
                    and st.reversal_frames == 0
                    and (now_ms - self.last_gesture_ms) > 260.0
                ):
                    st.emitted_sustained = True
                    self.pending_tap = None
                    g_type = self._resolve_gesture(st, now_ms)
                    pk = max(st.peak_upper_db, st.peak_lower_db)
                    gesture_evt = self._make_event(
                        g_type, now_ms, pk, onset_db, st.peak_vel_mps, st.peak_shift_hz, snr_db
                    )
                    self.last_gesture_ms = now_ms
                    self.last_dir = None if st.direction == "BIPOLAR" else st.direction
                    self.last_peak_db = pk
                elif max_score < release_db:
                    self.active_stroke = None
                    if not st.emitted_sustained and st.frames >= 2 and age_ms >= 32.0:
                        pk = max(st.peak_upper_db, st.peak_lower_db)
                        if (
                            self.cfg.enable_air_tap
                            and st.direction == "APPROACH"
                            and age_ms < 225.0
                            and (now_ms - self.last_gesture_ms) > 240.0
                        ):
                            self.pending_tap = (
                                "APPROACH",
                                now_ms,
                                pk,
                                st.peak_vel_mps,
                                st.peak_shift_hz,
                            )
                        elif (now_ms - self.last_gesture_ms) > 240.0:
                            g_type = self._resolve_gesture(st, now_ms)
                            gesture_evt = self._make_event(
                                g_type, now_ms, pk, onset_db, st.peak_vel_mps, st.peak_shift_hz, snr_db
                            )
                            self.last_gesture_ms = now_ms
                            self.last_dir = None if st.direction == "BIPOLAR" else st.direction
                            self.last_peak_db = pk

        self.frame_index += 1
        proc_ms = (time.perf_counter() - t_start) * 1000.0

        active_state = "IDLE"
        if self.active_stroke:
            active_state = "APPROACHING" if self.active_stroke.direction == "APPROACH" else "RECEDING"
        elif (
            self.last_dir is not None
            and (now_ms - self.last_gesture_ms) < self.cfg.recoil_guard_ms
        ):
            active_state = "RECOIL_GUARD"

        telemetry = {
            "frameIndex": self.frame_index,
            "sampleRate": self.cfg.sample_rate,
            "fftSize": self.cfg.fft_size,
            "carrierHz": self.cfg.carrier_hz,
            "carrierPeakDb": round(carrier_peak_db, 2),
            "noiseFloorDb": round(noise_floor_db, 2),
            "snrDb": round(snr_db, 2),
            "deadbandHz": round(effective_deadband_hz, 2),
            "upperBandScoreDb": round(upper_score_db, 2),
            "lowerBandScoreDb": round(lower_score_db, 2),
            "dopplerShiftHz": round(raw_shift_hz, 2),
            "radialVelocityMps": round(self.smoothed_vel, 3),
            "smoothedDisplacement": round(self.smoothed_disp, 4),
            "stereoAsymmetry": 0.0,
            "processingTimeMs": round(proc_ms, 2),
            "isCalibrated": self.is_calibrated,
            "activeState": active_state,
            "spectrumDb": np.round(zoom_db, 1).tolist(),
            "baselineDb": np.round(self.baseline_db, 1).tolist(),
        }
        return telemetry, gesture_evt

    def _resolve_gesture(self, st: StrokeState, now_ms: float) -> str:
        if st.direction == "BIPOLAR":
            if (now_ms - self.last_swipe_ms) < 620.0:
                self.last_swipe_ms = -1000.0
                return "SWIPE_PREV"
            self.last_swipe_ms = now_ms
            return "SWIPE_NEXT"
        return "PUSH" if st.direction == "APPROACH" else "PULL"

    def _make_event(
        self,
        g_type: str,
        now_ms: float,
        peak_db: float,
        thresh_db: float,
        vel: float,
        shift_hz: float,
        snr_db: float,
    ) -> Dict:
        ratio = peak_db / max(1.0, thresh_db)
        conf = min(0.99, max(0.55, 0.52 + math.tanh((ratio - 1.0) * 0.9) * 0.47))
        return {
            "id": f"py-{int(now_ms)}-{self.frame_index}",
            "type": g_type,
            "confidence": round(conf, 3),
            "peakVelocityMps": round(vel, 3),
            "dopplerShiftHz": round(shift_hz, 2),
            "snrDb": round(snr_db, 2),
        }


# Sensitivity presets: tuned trigger thresholds for different use cases.
# Higher sensitivity = easier to trigger (snappy, may false-trigger); lower = forgiving.
SENSITIVITY_PRESETS = {
    "focused": 1.30,   # tight thresholds — quick, responsive, practiced users
    "balanced": 1.00,  # default — the v1.0.1 tuning
    "relaxed": 0.65,   # forgiving — needs clear motion, few false triggers (good for practice/tutorial)
}


# Self-contained game-style training page (no external assets). __WS_PORT__ is
# filled in at serve time with the daemon's WebSocket port.
TUTORIAL_HTML = '''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SonicSonar · Gesture Training</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  :root { --cyan: #00e5ff; --bg: #050810; --panel: rgba(12,20,34,.86); --line: rgba(0,229,255,.22); --dim: #7d92ad; }
  html, body { height: 100%; }
  body {
    background: radial-gradient(ellipse at 50% 40%, #0b1a2e 0%, var(--bg) 70%);
    color: #e8f4ff; font-family: ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif;
    min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 24px;
    overflow-x: hidden;
  }
  .ring { position: fixed; left: 50%; top: 42%; width: 780px; height: 780px; margin: -390px 0 0 -390px;
    border-radius: 50%; border: 1px solid rgba(0,229,255,.10); animation: pulse 4s ease-out infinite; pointer-events: none; }
  .ring.r2 { animation-delay: 1.3s; } .ring.r3 { animation-delay: 2.6s; }
  @keyframes pulse { 0% { transform: scale(.35); opacity: .9; } 100% { transform: scale(1.25); opacity: 0; } }
  .card { position: relative; width: min(720px, 100%); background: var(--panel); border: 1px solid var(--line);
    border-radius: 20px; padding: 28px 30px 24px; box-shadow: 0 0 60px rgba(0,229,255,.08), 0 20px 60px rgba(0,0,0,.5);
    backdrop-filter: blur(6px); }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 13px; letter-spacing: .14em; color: var(--cyan);
    text-transform: uppercase; font-weight: 700; }
  .brand .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--cyan); box-shadow: 0 0 12px var(--cyan); animation: blink 1.6s infinite; }
  @keyframes blink { 50% { opacity: .35; } }
  .title { font-size: 26px; font-weight: 800; margin: 14px 0 4px; letter-spacing: .01em; }
  .sub { color: var(--dim); font-size: 13px; margin-bottom: 18px; }
  .progress { display: flex; gap: 6px; margin-bottom: 20px; }
  .seg { flex: 1; height: 7px; border-radius: 4px; background: rgba(255,255,255,.08); transition: background .3s, box-shadow .3s; }
  .seg.on { background: var(--cyan); box-shadow: 0 0 10px rgba(0,229,255,.6); }
  .stage { text-align: center; padding: 26px 16px 22px; border: 1px dashed rgba(0,229,255,.25); border-radius: 14px;
    background: rgba(0,229,255,.03); margin-bottom: 18px; min-height: 190px; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 10px; }
  .gicon { font-size: 56px; line-height: 1; animation: float 2.6s ease-in-out infinite; filter: drop-shadow(0 0 14px rgba(0,229,255,.35)); }
  @keyframes float { 50% { transform: translateY(-10px); } }
  .gname { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 24px; font-weight: 800; color: var(--cyan); letter-spacing: .06em; }
  .ginst { color: #c9dcee; font-size: 15px; max-width: 460px; }
  .counter { font-size: 12px; color: var(--dim); letter-spacing: .2em; text-transform: uppercase; }
  .steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 16px; }
  .step { font-size: 11px; padding: 8px 6px; border-radius: 9px; background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.07);
    color: var(--dim); text-align: center; line-height: 1.35; transition: all .25s; }
  .step.cur { border-color: var(--cyan); color: #fff; box-shadow: 0 0 14px rgba(0,229,255,.2); }
  .step.done { background: rgba(0,229,255,.14); border-color: rgba(0,229,255,.4); color: var(--cyan); }
  .step.done::before { content: "✓ "; font-weight: 800; }
  .log { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; color: var(--dim); background: rgba(0,0,0,.3);
    border-radius: 10px; padding: 10px 12px; height: 64px; overflow-y: auto; line-height: 1.7; }
  .log b { color: var(--cyan); }
  .btn { width: 100%; border: none; cursor: pointer; font-size: 17px; font-weight: 800; letter-spacing: .08em;
    padding: 15px; border-radius: 13px; color: #04121c; background: linear-gradient(135deg, #00e5ff, #66f0ff);
    box-shadow: 0 0 26px rgba(0,229,255,.35); transition: transform .12s, box-shadow .2s; margin-top: 14px; }
  .btn:hover { transform: translateY(-2px); box-shadow: 0 0 36px rgba(0,229,255,.55); }
  .btn.ghost { background: transparent; color: var(--cyan); border: 1px solid var(--cyan); box-shadow: none; font-size: 13px; padding: 10px; }
  .overlay { position: absolute; inset: 0; border-radius: 20px; background: rgba(3,7,14,.92); backdrop-filter: blur(4px);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; text-align: center; padding: 24px; z-index: 5; }
  .overlay h2 { font-size: 30px; font-weight: 800; letter-spacing: .04em; }
  .overlay p { color: var(--dim); font-size: 14px; max-width: 440px; line-height: 1.6; }
  .overlay.hidden, .hidden { display: none !important; }
  .win { text-align: center; }
  .win h2 { font-size: 30px; color: var(--cyan); text-shadow: 0 0 30px rgba(0,229,255,.5); }
  .confetti { position: fixed; width: 10px; height: 10px; border-radius: 2px; pointer-events: none; animation: fall 2.4s linear forwards; }
  @keyframes fall { to { transform: translateY(105vh) rotate(540deg); opacity: 0; } }
  .err { color: #ff7b7b; font-size: 12px; margin-top: 10px; }
</style>
</head>
<body>
<div class="ring"></div><div class="ring r2"></div><div class="ring r3"></div>

<div class="card">
  <div class="brand"><span class="dot"></span> SonicSonar · Gesture Training</div>

  <div id="intro">
    <div class="title">Train your touchless control</div>
    <div class="sub">8 real-gesture checkpoints · the daemon is listening to your ultrasonic sonar right now.</div>
    <button class="btn" id="startBtn">▶ PRESS START</button>
    <div class="err" id="connErr"></div>
  </div>

  <div id="game" class="hidden">
    <div class="title">Control Checkpoints</div>
    <div class="sub">Hand 8–35 cm above your keyboard · speaker volume 60–80% · move slowly at first.</div>
    <div class="progress" id="progress"></div>
    <div class="stage">
      <div class="counter" id="counter"></div>
      <div class="gicon" id="gicon">👋</div>
      <div class="gname" id="gname">READY</div>
      <div class="ginst" id="ginst">Press START to begin.</div>
    </div>
    <div class="steps" id="steps"></div>
    <div class="log" id="log">awaiting gestures…</div>
    <button class="btn ghost" id="againBtn">↺ Practice again</button>
  </div>

  <div id="win" class="overlay hidden">
    <div class="win">
      <h2>ALL CHECKPOINTS PASSED 🎉</h2>
      <p>Your sonar control is trained. Now run <b style="color:var(--cyan)">./sonicsonar.sh</b> with a real profile and control your Mac — no touchpad needed.</p>
    </div>
    <button class="btn" id="againBtn2">↺ Practice again</button>
  </div>
</div>

<script>
(function () {
  var WS_PORT = "__WS_PORT__";
  var GESTURES = {
    PUSH: { icon: "👉", name: "PUSH" },
    PULL: { icon: "✋", name: "PULL" },
    SWIPE_NEXT: { icon: "➡️", name: "SWIPE →" },
    SWIPE_PREV: { icon: "⬅️", name: "SWIPE ←" },
    AIR_TAP: { icon: "✌️", name: "AIR-TAP" }
  };
  var TOTAL = 8;
  var STEP_LABELS = [
    "Push toward keyboard", "Pull away", "Swipe ←→", "Swipe →←",
    "Flick tap", "Swipe again", "Reverse swipe", "Final flick"
  ];
  var started = false, complete = false, logs = [];
  var ws = null;

  function $(id) { return document.getElementById(id); }

  function buildSteps() {
    var html = "";
    for (var i = 0; i < TOTAL; i++) {
      html += '<div class="step" id="st' + (i + 1) + '">' + STEP_LABELS[i] + '</div>';
    }
    $("steps").innerHTML = html;
    var p = "";
    for (var j = 0; j < TOTAL; j++) p += '<div class="seg" id="pg' + (j + 1) + '"></div>';
    $("progress").innerHTML = p;
  }

  function logGesture(g) {
    var line = '<b>' + g.type + '</b> · Δf ' + (g.dopplerShiftHz >= 0 ? "+" : "") + g.dopplerShiftHz.toFixed(0) +
      ' Hz · v ' + (g.peakVelocityMps >= 0 ? "+" : "") + g.peakVelocityMps.toFixed(2) + ' m/s';
    logs.unshift(line);
    if (logs.length > 4) logs.pop();
    $("log").innerHTML = logs.join("<br>") || "awaiting gestures…";
  }

  function render(s) {
    if (s.complete) {
      complete = true;
      showWin();
      return;
    }
    var stepIdx = Math.max(0, Math.min(TOTAL - 1, (s.step || 1) - 1));
    var gi = GESTURES[s.required] || { icon: "🎯", name: s.required || "READY" };
    $("gicon").textContent = gi.icon;
    $("gname").textContent = gi.name;
    $("ginst").textContent = s.label || "";
    $("counter").textContent = (s.step || 1) + " / " + TOTAL + " checkpoints";
    for (var i = 1; i <= TOTAL; i++) {
      var el = $("st" + i), pe = $("pg" + i);
      el.className = "step" + (i <= s.step ? " done" : (i === s.step + 1 ? " cur" : ""));
      pe.className = "seg" + (i <= s.step ? " on" : "");
    }
  }

  function showWin() {
    $("game").classList.add("hidden");
    $("win").classList.remove("hidden");
    for (var k = 0; k < 40; k++) {
      var c = document.createElement("div");
      c.className = "confetti";
      c.style.left = Math.random() * 100 + "vw";
      c.style.background = ["#00e5ff", "#7c5cff", "#ff5ca8", "#ffd166"][k % 4];
      c.style.animationDelay = (Math.random() * 0.9) + "s";
      document.body.appendChild(c);
      (function (n) { setTimeout(function () { n.remove(); }, 2600); })(c);
    }
  }

  function hideOverlays() {
    $("intro").classList.add("hidden");
    $("win").classList.add("hidden");
    $("game").classList.remove("hidden");
  }

  function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

  function connect() {
    ws = new WebSocket("ws://" + location.hostname + ":" + WS_PORT);
    ws.onopen = function () { $("connErr").textContent = ""; };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.type === "gesture") logGesture(m.gesture);
      if (m.type === "tutorial") render(m);
    };
    ws.onclose = function () {
      $("connErr").textContent = "Reconnecting to daemon…";
      setTimeout(connect, 1500);
    };
    ws.onerror = function () { $("connErr").textContent = "Can't reach the daemon — is ./sonicsonar.sh tutorial running?"; };
  }

  function start() {
    started = true;
    send({ type: "tutorial_start" });
    hideOverlays();
  }
  function again() {
    complete = false;
    send({ type: "tutorial_reset" });
    hideOverlays();
  }

  buildSteps();
  $("startBtn").addEventListener("click", start);
  $("againBtn").addEventListener("click", again);
  $("againBtn2").addEventListener("click", again);
  connect();
})();
</script>
</body>
</html>
'''


class TutorialTracker:
    """Game-style 8-checkpoint gesture training driven by real DSP gestures."""

    STEP_GESTURES = [
        "PUSH", "PULL", "SWIPE_NEXT", "SWIPE_PREV",
        "AIR_TAP", "SWIPE_NEXT", "SWIPE_PREV", "AIR_TAP",
    ]
    STEP_LABELS = [
        "Push your hand toward the keyboard (flick forward)",
        "Pull your hand back toward you",
        "Swipe left → right across the sonar field",
        "Swipe right → left across the sonar field",
        "Flick: push in, then pull back quickly (air-tap)",
        "Swipe left → right again — smooth and steady",
        "Swipe right → left again",
        "Final flick — nail the air-tap timing",
    ]

    def __init__(self) -> None:
        self.step = 0          # number of completed checkpoints
        self.started = False
        self.completed = False

    def start(self) -> None:
        self.step = 0
        self.started = True
        self.completed = False

    def reset(self) -> None:
        self.step = 0
        self.started = False
        self.completed = False

    def handle(self, gesture_type: str) -> Dict:
        if not self.started or self.completed:
            return self.state()
        if gesture_type == self.STEP_GESTURES[self.step]:
            self.step += 1
            if self.step >= len(self.STEP_GESTURES):
                self.completed = True
        return self.state()

    def state(self) -> Dict:
        total = len(self.STEP_GESTURES)
        if self.completed:
            return {"type": "tutorial", "step": total, "total": total,
                    "required": "COMPLETE", "label": "All checkpoints passed!",
                    "complete": True, "started": self.started}
        if not self.started:
            return {"type": "tutorial", "step": 0, "total": total,
                    "required": "READY", "label": "Press PRESS START in the browser",
                    "complete": False, "started": False}
        return {"type": "tutorial", "step": self.step, "total": total,
                "required": self.STEP_GESTURES[self.step],
                "label": self.STEP_LABELS[self.step],
                "complete": False, "started": True}


def _start_tutorial_http(port: int, ws_port: int) -> None:
    """Serve the game-style training page on a local HTTP port (daemon thread)."""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    body = TUTORIAL_HTML.replace("__WS_PORT__", str(ws_port)).encode("utf-8")

    class _TutorialHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path in ("/", "/tutorial"):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args) -> None:  # keep the terminal quiet
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), _TutorialHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"\n[i] TUTORIAL PAGE READY  →  http://127.0.0.1:{port}/tutorial")
    if platform.system() == "Darwin":
        subprocess.Popen(
            ["open", f"http://127.0.0.1:{port}/tutorial"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )


# Action profiles: how gestures map to real OS-level shortcuts (see --profile).
PROFILE_HINTS = {
    "presentation": "slides & docs: ↑ ↓ → ← Space · HOLD = fullscreen",
    "media": "Spotify/YouTube: volume ▲▼ · tracks ⏮⏭ · AIR-TAP = play/pause",
    "desktop": "macOS system: Mission Control · Spaces · Cmd-` window cycle · Spotlight",
}


def trigger_os_shortcut(gesture_type: str, profile: str = "presentation") -> None:
    """Dispatches real OS-level keyboard/media shortcuts for the selected control profile."""
    profiles = {
        # Slides, PDFs, documents: hands-free presenting
        "presentation": {
            "PUSH": ("key", "up"),
            "PULL": ("key", "down"),
            "SWIPE_NEXT": ("key", "right"),
            "SWIPE_PREV": ("key", "left"),
            "AIR_TAP": ("key", "space"),
            "HOLD_TOGGLE": ("combo", "cmd", "f"),
        },
        # Spotify / YouTube / QuickTime / VLC: volume, tracks, play-pause
        "media": {
            "PUSH": ("media", "media_volume_up"),
            "PULL": ("media", "media_volume_down"),
            "SWIPE_NEXT": ("media", "media_next"),
            "SWIPE_PREV": ("media", "media_previous"),
            "AIR_TAP": ("media", "media_play_pause"),
            "HOLD_TOGGLE": ("media", "media_mute"),
        },
        # macOS system navigation: Spaces, Mission Control, window cycling, Spotlight
        # NOTE: synthetic Cmd-Tab is hard-blocked by macOS (the switcher ignores fake
        # keypresses), so AIR_TAP maps to Cmd-` (cycle windows of the current app).
        "desktop": {
            "PUSH": ("combo", "ctrl", "up"),
            "PULL": ("combo", "ctrl", "down"),
            "SWIPE_NEXT": ("combo", "ctrl", "right"),
            "SWIPE_PREV": ("combo", "ctrl", "left"),
            "AIR_TAP": ("combo", "cmd", "`"),
            "HOLD_TOGGLE": ("combo", "cmd", "space"),
        },
    }
    action = profiles.get(profile, profiles["presentation"]).get(gesture_type)
    if not action:
        return

    try:
        from pynput.keyboard import Controller, Key

        kb = Controller()
        kind = action[0]

        if kind in ("key", "media"):
            key = getattr(Key, action[1])
            kb.press(key)
            kb.release(key)
            return

        if kind == "combo":
            mods = {"cmd": Key.cmd, "ctrl": Key.ctrl, "alt": Key.alt, "shift": Key.shift}
            sub = action[2]
            sub_key = sub if len(sub) == 1 else getattr(Key, sub)
            with kb.pressed(mods[action[1]]):
                kb.tap(sub_key)
            return
    except ImportError:
        pass

    # Fallbacks when pynput is unavailable: osascript on macOS, xdotool on Linux.
    sys_name = platform.system()
    if sys_name == "Darwin":
        darwin_fb = {
            ("presentation", "PUSH"): "key code 126",
            ("presentation", "PULL"): "key code 125",
            ("presentation", "SWIPE_NEXT"): "key code 124",
            ("presentation", "SWIPE_PREV"): "key code 123",
            ("presentation", "AIR_TAP"): "key code 49",
            ("media", "AIR_TAP"): "key code 49",
            ("desktop", "PUSH"): "key code 126 using {control down}",
            ("desktop", "PULL"): "key code 125 using {control down}",
            ("desktop", "SWIPE_NEXT"): "key code 124 using {control down}",
            ("desktop", "SWIPE_PREV"): "key code 123 using {control down}",
            ("desktop", "AIR_TAP"): "keystroke ` using {command down}",
            ("desktop", "HOLD_TOGGLE"): "keystroke space using {command down}",
        }
        script = darwin_fb.get((profile, gesture_type))
        if script:
            subprocess.Popen(
                ["osascript", "-e", f'tell application "System Events" to {script}'],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    elif sys_name == "Linux":
        linux_fb = {
            ("presentation", "PUSH"): "Up",
            ("presentation", "PULL"): "Down",
            ("presentation", "SWIPE_NEXT"): "Right",
            ("presentation", "SWIPE_PREV"): "Left",
            ("presentation", "AIR_TAP"): "space",
            ("media", "AIR_TAP"): "XF86AudioPlay",
            ("media", "PUSH"): "XF86AudioRaiseVolume",
            ("media", "PULL"): "XF86AudioLowerVolume",
            ("media", "SWIPE_NEXT"): "XF86AudioNext",
            ("media", "SWIPE_PREV"): "XF86AudioPrev",
            ("desktop", "PUSH"): "ctrl+Up",
            ("desktop", "PULL"): "ctrl+Down",
            ("desktop", "SWIPE_NEXT"): "ctrl+Right",
            ("desktop", "SWIPE_PREV"): "ctrl+Left",
        }
        k = linux_fb.get((profile, gesture_type))
        if k:
            subprocess.Popen(["xdotool", "key", k], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def run_daemon(args: argparse.Namespace) -> None:
    import sounddevice as sd
    import websockets

    preset_name = args.sensitivity_preset or ("relaxed" if args.tutorial else "balanced")
    preset_sens = SENSITIVITY_PRESETS[preset_name]
    sens = args.sensitivity if args.sensitivity is not None else preset_sens
    cfg = DSPConfig(
        sample_rate=args.sample_rate,
        carrier_hz=args.carrier,
        sensitivity=sens,
        output_gain=args.gain,
    )
    processor = UltrasonicDopplerProcessor(cfg)
    clients: Set = set()
    tracker = TutorialTracker()
    loop = asyncio.get_running_loop()
    pcm_queue: asyncio.Queue[np.ndarray] = asyncio.Queue(maxsize=32)
    mic_health = {"rms": 0.0, "silent_chunks": 0}

    phase = 0.0

    def audio_callback(indata: np.ndarray, outdata: np.ndarray, frames: int, time_info, status) -> None:
        nonlocal phase
        f0 = processor.cfg.carrier_hz
        fs = processor.cfg.sample_rate
        inc = 2.0 * math.pi * f0 / fs
        idx = np.arange(frames, dtype=np.float64)
        tone = processor.cfg.output_gain * np.sin(phase + idx * inc)
        phase = (phase + frames * inc) % (2.0 * math.pi)
        outdata[:, 0] = tone.astype(np.float32)
        if outdata.shape[1] > 1:
            outdata[:, 1] = tone.astype(np.float32)

        mono_in = indata[:, 0].copy()
        rms = float(np.sqrt(np.mean(mono_in.astype(np.float64) ** 2)))
        mic_health["rms"] = rms
        mic_health["silent_chunks"] = mic_health["silent_chunks"] + 1 if rms < 1e-4 else 0
        try:
            loop.call_soon_threadsafe(pcm_queue.put_nowait, mono_in)
        except asyncio.QueueFull:
            pass

    async def ws_handler(websocket) -> None:
        clients.add(websocket)
        print(f"[SonicSonar] Web studio connected ({len(clients)} active)")
        try:
            async for message in websocket:
                data = json.loads(message)
                if data.get("type") == "config" and "config" in data:
                    processor.update_config(data["config"])
                elif data.get("type") == "calibrate":
                    processor.begin_calibration()
                    asyncio.get_running_loop().call_later(1.4, processor.finish_calibration)
                elif data.get("type") == "tutorial_start":
                    tracker.start()
                    if clients:
                        msg = json.dumps({"type": "tutorial", **tracker.state()})
                        await asyncio.gather(*(c.send(msg) for c in list(clients)), return_exceptions=True)
                elif data.get("type") == "tutorial_reset":
                    tracker.reset()
                    if clients:
                        msg = json.dumps({"type": "tutorial", **tracker.state()})
                        await asyncio.gather(*(c.send(msg) for c in list(clients)), return_exceptions=True)
        finally:
            clients.discard(websocket)

    async def dsp_consumer() -> None:
        frame_counter = 0
        last_tut_step = 0
        last_status_ms = time.monotonic() * 1000.0
        last_silence_warn_ms = -60000.0
        while True:
            chunk = await pcm_queue.get()
            telemetry, gesture = processor.process_chunk(chunk)
            frame_counter += 1

            now_ms = time.monotonic() * 1000.0

            if gesture:
                print(
                    f"\n[GESTURE] {gesture['type']:11s} | v={gesture['peakVelocityMps']:+.2f} m/s | "
                    f"Δf={gesture['dopplerShiftHz']:+.1f} Hz | conf={gesture['confidence']*100:.0f}%"
                    + ("  → key sent" if args.os_control else "")
                )
                if args.os_control and not args.tutorial:
                    trigger_os_shortcut(gesture["type"], args.profile)
                if args.tutorial:
                    tut = tracker.handle(gesture["type"])
                    if tut["step"] != last_tut_step:
                        last_tut_step = tut["step"]
                        if tut["complete"]:
                            print(
                                "\n[TUTORIAL] ALL 8 CHECKPOINTS PASSED — sonar control trained!\n"
                                "         Run ./sonicsonar.sh (or ./sonicsonar.sh <profile>) to control your Mac."
                            )
                        else:
                            print(
                                f"\n[TUTORIAL] ✓ checkpoint {tut['step']}/8 — {gesture['type']} detected"
                                f"  ·  next: {tut['required']} — {tut['label']}"
                            )
                    if clients:
                        msg = json.dumps({"type": "tutorial", **tut})
                        await asyncio.gather(*(c.send(msg) for c in list(clients)), return_exceptions=True)
                if clients:
                    msg = json.dumps({"type": "gesture", "gesture": gesture})
                    await asyncio.gather(*(c.send(msg) for c in list(clients)), return_exceptions=True)

            if clients and frame_counter % 3 == 0:
                msg = json.dumps({"type": "telemetry", "frame": telemetry})
                await asyncio.gather(*(c.send(msg) for c in list(clients)), return_exceptions=True)

            # ---- Live heartbeat every ~2 s so the engine is never a silent mystery ----
            if now_ms - last_status_ms >= 2000.0:
                last_status_ms = now_ms
                state = telemetry.get("activeState", "IDLE")
                print(
                    f"\r[LIVE] SNR {telemetry['snrDb']:5.1f} dB | carrier {telemetry['carrierPeakDb']:6.1f} dBFS"
                    f" | hand v {telemetry['radialVelocityMps']:+.2f} m/s | {state:13s}"
                    f" | calibrated {'YES' if telemetry['isCalibrated'] else 'no '} ",
                    end="",
                    flush=True,
                )

            # ---- Loud warning when macOS is blocking / muting the microphone ----
            if (
                mic_health["silent_chunks"] > 280  # ~3 s of 10.7 ms blocks
                and now_ms - last_silence_warn_ms > 12000.0
            ):
                last_silence_warn_ms = now_ms
                print(
                    "\n\n[!] MICROPHONE IS SILENT — macOS is likely blocking mic access.\n"
                    "      System Settings → Privacy & Security → Microphone → enable your terminal app\n"
                    "      (Terminal, iTerm2, or VS Code if running from its integrated terminal),\n"
                    "      then restart the daemon. Also set Sound → Input = Built-in Microphone.\n"
                )

    os_ctrl_note = (
        "ON  (arrow keys / spacebar go to the focused app)"
        if args.os_control
        else "off  (add --os-control to enable)"
    )
    print("=" * 68)
    print(" SONICSONAR NATIVE DSP DAEMON — touchless ultrasonic control")
    print("-" * 68)
    print(f"   carrier    : {cfg.carrier_hz:.0f} Hz (inaudible CW ultrasound)")
    print(f"   stream     : {cfg.sample_rate} Hz full-duplex, ~10 ms blocks")
    print(f"   telemetry  : ws://{args.host}:{args.port}")
    print(f"   os control : {os_ctrl_note}")
    print(f"   sensitivity: {preset_name} preset (sens={sens:.2f}) — focused=snappy, balanced=normal, relaxed=forgiving")
    print(f"   profile    : {args.profile}  ({PROFILE_HINTS.get(args.profile, ' ')})")
    if args.tutorial:
        print(f"   tutorial   : ON  → game-style training at http://127.0.0.1:{args.tutorial_port}/tutorial")
    print("-" * 68)
    print(" [i] macOS permissions: System Settings → Privacy & Security →")
    print("     Microphone AND Accessibility → enable your TERMINAL app")
    print("     (or VS Code / iTerm if running from one of those)")
    print(" [i] Speaker volume 60–80% · hand 8–35 cm in front of the keyboard")
    print(" [i] A [LIVE] status line prints every 2 s — SNR should be > 20 dB.")
    print(" [i] Gestures: Push / Pull / Swipe / Air-Tap · Ctrl+C to stop.")
    print("=" * 68)

    def _finish_initial_calibration() -> None:
        ok = processor.finish_calibration()
        if ok:
            print("\n[i] Noise-floor calibration complete — gestures are LIVE.")
        else:
            print("\n[i] Calibration needs more audio — auto warm-up continues.")

    # Auto-calibrate the stationary baseline right after the stream settles.
    processor.begin_calibration()
    loop.call_later(1.6, _finish_initial_calibration)

    if args.tutorial:
        _start_tutorial_http(args.tutorial_port, args.port)

    with sd.Stream(
        samplerate=cfg.sample_rate,
        blocksize=cfg.hop_size,
        channels=1,
        dtype="float32",
        latency="low",
        callback=audio_callback,
    ):
        async with websockets.serve(ws_handler, args.host, args.port):
            await dsp_consumer()


def main() -> None:
    parser = argparse.ArgumentParser(description="SonicSonar Ultrasonic Doppler DSP & OS Daemon")
    parser.add_argument("--host", default="127.0.0.1", help="WebSocket bind host")
    parser.add_argument("--port", type=int, default=8765, help="WebSocket bind port")
    parser.add_argument("--carrier", type=float, default=19500.0, help="Ultrasonic carrier frequency in Hz")
    parser.add_argument("--sample-rate", type=int, default=48000, help="Audio sample rate in Hz")
    parser.add_argument("--gain", type=float, default=0.45, help="Speaker ultrasonic amplitude (0.05..0.95)")
    parser.add_argument("--sensitivity", type=float, default=None, help="Gesture detection sensitivity (0.4..2.0) — overrides preset")
    parser.add_argument("--sensitivity-preset", choices=["focused", "balanced", "relaxed"], default=None,
                        help="Sensitivity preset: focused=snappy, balanced=normal, relaxed=forgiving")
    parser.add_argument("--tutorial", action="store_true",
                        help="Run game-style gesture training in the browser (serves http://127.0.0.1:8766/tutorial)")
    parser.add_argument("--tutorial-port", type=int, default=8766, help="HTTP port for the tutorial page")
    parser.add_argument("--os-control", action="store_true", help="Dispatch OS-wide keyboard/media actions on gesture")
    parser.add_argument(
        "--profile",
        choices=["presentation", "media", "desktop"],
        default="presentation",
        help="Gesture-to-shortcut mapping (presentation/media/desktop)",
    )
    parser.add_argument("--list-devices", action="store_true", help="List audio input/output devices and exit")
    args = parser.parse_args()

    if args.list_devices:
        import sounddevice as sd

        print(sd.query_devices())
        sys.exit(0)

    try:
        asyncio.run(run_daemon(args))
    except KeyboardInterrupt:
        print("\n[SonicSonar] Stopped cleanly.")


if __name__ == "__main__":
    main()
