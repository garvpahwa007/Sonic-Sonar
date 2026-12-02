# SonicSonar

**Camera-Less, Hardware-Free 19.5 kHz Ultrasonic Doppler Gesture Recognition Engine & Touchless Spatial Studio**

SonicSonar converts standard consumer laptop speakers and microphones into a real-time touchless 3D gesture controller—requiring **zero cameras (`video: false`)** and **zero external sensors**.

---

## Core Signal Processing Architecture

1. **Continuous Ultrasonic Carrier Emission:** Click-free linear-ramped `19.5 kHz` continuous sine wave (with adaptive multi-frequency hardware sweep across `17.5–20.5 kHz`).
2. **Raw Unprocessed Microphone Capture:** Disables WebRTC `echoCancellation`, `noiseSuppression`, and `autoGainControl` so the browser does not subtract the speaker's ultrasonic carrier.
3. **4th-Order Butterworth Bandpass Cascade:** Rejects audible room noise, speech, music, and applause (`<12 kHz`) by **>65 dB**.
4. **8192-Point 4-Term Blackman-Harris STFT (`5.86 Hz/bin` at `48 kHz`):** Provides **-92 dB sidelobe suppression**, cleanly resolving `-70 dBFS` hand echoes adjacent to a `-18 dBFS` direct speaker-to-mic carrier peak.
5. **Kinematics Classifier & Recoil Guard:**
   - Computes radial hand velocity via $\Delta f = \frac{2 \cdot v \cdot f_0}{c}$.
   - Relative dB sideband dominance (`|E+ - E-| >= 4.5 dB`) separates directional **Push** / **Pull** from cross-sensor **Swipe**.
   - Direct apex reversal detector classifies crisp forward-back bounces (`<265 ms`) as **Air-Tap**, while a `380 ms` **Recoil Guard** prevents return-stroke misfires.

---

## Running Locally

### 🌐 Production Deployment (Live)
**https://sonic-sonar.vercel.app** — Vercel project `sonic-sonar` (team `404CNF`), production target `dpl_3N7NSrDQ1tgfrkjjr4DpUTAB82d2`, Node 26.x, Turbopack build. Served over HTTPS with `Permissions-Policy: microphone=*` so real laptop speaker/mic ultrasonic Doppler sensing works directly in production browsers. The downloadable Python daemon is hosted at `/engine/sonicsonar_daemon.py`.

### 1. Next.js Web Studio
```bash
npm install
npm run dev
```
Open `http://localhost:3000` (or the deployed HTTPS Vercel URL) and click **Start Ultrasonic Engine**.

### 2. Native Python `<10ms` DSP & OS-Wide Controller Daemon
Control desktop apps system-wide (Keynote, PowerPoint, Google Slides, PDF readers, Spotify, YouTube) via PortAudio/`sounddevice` + `scipy`:
```bash
cd engine
pip install -r requirements.txt
python sonicsonar_daemon.py --carrier 19500 --os-control
```

### 3. Run Physics & DSP Unit Tests
```bash
pytest -v engine/test_dsp_physics.py
```
