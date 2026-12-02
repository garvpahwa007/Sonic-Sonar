import math
import numpy as np
from sonicsonar_daemon import (
    DSPConfig,
    SPEED_OF_SOUND_MPS,
    UltrasonicDopplerProcessor,
    doppler_hz_to_velocity,
    velocity_to_doppler_hz,
)


def synthesize_acoustic_stream(
    duration_sec: float,
    fs: int,
    carrier_hz: float,
    velocity_fn,
    echo_amp_fn,
    speech_clutter_amp: float = 0.08,
) -> np.ndarray:
    n = int(duration_sec * fs)
    out = np.zeros(n, dtype=np.float32)
    c_phase = 0.0
    e_phase = 0.0
    s_phase = 0.0
    rng = np.random.default_rng(42)
    noise = rng.normal(0.0, 0.00008, size=n)

    two_pi_fs = 2.0 * math.pi / fs
    for i in range(n):
        t = i / fs
        v = velocity_fn(t)
        a_echo = echo_amp_fn(t)
        df = (2.0 * v * carrier_hz) / SPEED_OF_SOUND_MPS

        c_phase = (c_phase + two_pi_fs * carrier_hz) % (2.0 * math.pi)
        e_phase = (e_phase + two_pi_fs * (carrier_hz + df)) % (2.0 * math.pi)
        s_phase = (s_phase + two_pi_fs * 850.0) % (2.0 * math.pi)

        out[i] = (
            0.12 * math.sin(c_phase)
            + a_echo * math.sin(e_phase)
            + speech_clutter_amp * math.sin(s_phase)
            + noise[i]
        )
    return out


def test_doppler_math_roundtrip():
    df = velocity_to_doppler_hz(0.85, 19500.0)
    assert 95.0 < df < 98.0
    v = doppler_hz_to_velocity(df, 19500.0)
    assert abs(v - 0.85) < 1e-6


def test_butterworth_rejects_audible_speech_and_detects_push_with_recoil_guard():
    cfg = DSPConfig(sample_rate=48000, fft_size=8192, hop_size=512, carrier_hz=19500.0)
    proc = UltrasonicDopplerProcessor(cfg)

    # 0.0..0.35s idle calibration, 0.35..0.58s PUSH (+0.95 m/s), 0.60..0.82s lazy recoil (-0.30 m/s)
    def vel(t: float) -> float:
        if 0.35 <= t <= 0.58:
            return 0.95
        if 0.60 <= t <= 0.82:
            return -0.30
        return 0.0

    def amp(t: float) -> float:
        if 0.35 <= t <= 0.58:
            return 0.015
        if 0.60 <= t <= 0.82:
            return 0.0035
        return 0.0002

    pcm = synthesize_acoustic_stream(1.1, 48000, 19500.0, vel, amp, speech_clutter_amp=0.15)
    events = []
    for start in range(0, len(pcm) - 512, 512):
        now_ms = (start / 48000.0) * 1000.0
        _, g = proc.process_chunk(pcm[start : start + 512], now_ms=now_ms)
        if g:
            events.append(g)

    assert len(events) == 1, f"Expected single PUSH without recoil misfire, got {events}"
    assert events[0]["type"] == "PUSH"
    assert events[0]["peakVelocityMps"] > 0.5


def test_detects_pull_and_air_tap():
    cfg = DSPConfig(sample_rate=48000, fft_size=8192, hop_size=512, carrier_hz=19500.0)
    proc = UltrasonicDopplerProcessor(cfg)

    # 0.0..0.35s idle, 0.36..0.47s crisp push (+1.05 m/s), 0.50..0.63s crisp pull (-1.05 m/s) -> AIR_TAP!
    # Then 1.10..1.35s sustained pull (-0.90 m/s) -> PULL!
    def vel(t: float) -> float:
        if 0.36 <= t <= 0.47:
            return 1.05
        if 0.50 <= t <= 0.63:
            return -1.05
        if 1.10 <= t <= 1.35:
            return -0.90
        return 0.0

    def amp(t: float) -> float:
        if (0.36 <= t <= 0.47) or (0.50 <= t <= 0.63) or (1.10 <= t <= 1.35):
            return 0.018
        return 0.0002

    pcm = synthesize_acoustic_stream(1.65, 48000, 19500.0, vel, amp)
    events = []
    for start in range(0, len(pcm) - 512, 512):
        now_ms = (start / 48000.0) * 1000.0
        _, g = proc.process_chunk(pcm[start : start + 512], now_ms=now_ms)
        if g:
            events.append(g["type"])

    assert "AIR_TAP" in events, f"Expected AIR_TAP in {events}"
    assert "PULL" in events, f"Expected PULL in {events}"
