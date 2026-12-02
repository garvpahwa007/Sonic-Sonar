'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Crosshair,
  Eye,
  FolderOpen,
  Layers,
  Lock,
  RotateCcw,
  Unlock,
} from 'lucide-react';
import { GestureEvent } from '@/lib/sonicsonar/types';

interface MedicalVolumeWorkspaceProps {
  latestGesture: GestureEvent | null;
  radialVelocityMps: number;
  continuousControl: boolean;
}

type PlaneMode = 'AXIAL' | 'CORONAL' | 'SAGITTAL';
type ContrastPreset = 'BRAIN_T1' | 'ANGIO_VESSEL' | 'BONE_CT' | 'THERMAL_OR';

const PRESETS: ContrastPreset[] = ['BRAIN_T1', 'ANGIO_VESSEL', 'BONE_CT', 'THERMAL_OR'];
const PLANES: PlaneMode[] = ['AXIAL', 'CORONAL', 'SAGITTAL'];

/**
 * Generates a realistic 64x128x128 3D Neuro-Vascular MRI Phantom volume once on client
 * so Axial, Coronal, and Sagittal reconstructions are mathematically consistent 3D slices!
 */
function buildVolumetricPhantom(): Uint8Array {
  const D = 64;
  const H = 128;
  const W = 128;
  const vol = new Uint8Array(D * H * W);

  for (let z = 0; z < D; z++) {
    const nz = (z - D / 2) / (D * 0.44);
    for (let y = 0; y < H; y++) {
      const ny = (y - H / 2) / (H * 0.44);
      for (let x = 0; x < W; x++) {
        const nx = (x - W / 2) / (W * 0.38);

        // Cranial ellipsoid shell
        const rEllip = nx * nx + ny * ny * 0.82 + nz * nz * 0.95;
        let val = 6;

        if (rEllip < 1.02 && rEllip >= 0.88) {
          // Skull / cortical bone rim
          val = 215;
        } else if (rEllip < 0.88 && rEllip >= 0.81) {
          // CSF subarachnoid layer
          val = 38;
        } else if (rEllip < 0.81) {
          // Cortical gyri/sulci folding pattern
          const angle = Math.atan2(ny, nx);
          const sulci =
            Math.sin(angle * 10 + nz * 3.5) * Math.cos(rEllip * 9.0 + ny * 4.0);
          // Hemispheric fissure
          if (Math.abs(nx) < 0.035 && ny > -0.65 && ny < 0.72) {
            val = 32;
          } else {
            val = rEllip > 0.56 ? 132 + sulci * 24 : 108 + sulci * 12;
          }

          // Lateral ventricles (butterfly CSF cavities)
          const vx = Math.abs(nx) - 0.16 - Math.abs(ny) * 0.12;
          const vy = ny + 0.04;
          const vz = nz - 0.02;
          if (vx * vx * 9 + vy * vy * 3.4 + vz * vz * 7 < 0.16) {
            val = 26;
          }

          // Thalamus / basal ganglia deep nuclei
          const bx = Math.abs(nx) - 0.22;
          const by = ny - 0.05;
          if (bx * bx * 12 + by * by * 8 + nz * nz * 9 < 0.18) {
            val = 156;
          }

          // Target vascular lesion / contrast-enhanced ROI in right hemisphere for surgical localization
          const lx = nx - 0.34;
          const ly = ny + 0.18;
          const lz = nz - 0.12;
          const lDist = lx * lx + ly * ly + lz * lz;
          if (lDist < 0.028) {
            val = lDist < 0.008 ? 248 : 205;
          }
        }

        vol[z * H * W + y * W + x] = Math.max(0, Math.min(255, Math.round(val)));
      }
    }
  }
  return vol;
}

export const MedicalVolumeWorkspace: React.FC<MedicalVolumeWorkspaceProps> = ({
  latestGesture,
  radialVelocityMps,
  continuousControl,
}) => {
  const volume = useMemo(() => buildVolumetricPhantom(), []);
  const [plane, setPlane] = useState<PlaneMode>('AXIAL');
  const [preset, setPreset] = useState<ContrastPreset>('BRAIN_T1');
  const [sliceIndex, setSliceIndex] = useState<number>(32); // 0..63 (or uploaded length-1)
  const [zoom, setZoom] = useState<number>(1.0);
  const [windowCenter, setWindowCenter] = useState<number>(125);
  const [windowWidth, setWindowWidth] = useState<number>(210);
  const [sterileLocked, setSterileLocked] = useState<boolean>(false);
  const [crosshair, setCrosshair] = useState<{ x: number; y: number }>({
    x: 0.63,
    y: 0.42,
  });
  const [uploadedSlices, setUploadedSlices] = useState<
    Array<{ name: string; url: string }>
  >([]);

  const sliceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const threeContainerRef = useRef<HTMLDivElement | null>(null);
  const slicePlaneMeshRef = useRef<THREE.Mesh | null>(null);
  const organGroupRef = useRef<THREE.Group | null>(null);
  const lastGestureIdRef = useRef<string | null>(null);
  const fracSliceRef = useRef<number>(32);

  const maxSlices = uploadedSlices.length > 0 ? uploadedSlices.length : 64;

  // Respond to discrete ultrasonic gestures
  useEffect(() => {
    if (!latestGesture || latestGesture.id === lastGestureIdRef.current) return;
    lastGestureIdRef.current = latestGesture.id;

    if (latestGesture.type === 'AIR_TAP') {
      setSterileLocked((prev) => !prev);
      return;
    }
    if (sterileLocked) return;

    switch (latestGesture.type) {
      case 'PUSH':
        setSliceIndex((prev) => {
          const next = Math.min(maxSlices - 1, prev + 3);
          fracSliceRef.current = next;
          return next;
        });
        break;
      case 'PULL':
        setSliceIndex((prev) => {
          const next = Math.max(0, prev - 3);
          fracSliceRef.current = next;
          return next;
        });
        break;
      case 'SWIPE_NEXT':
        setPlane((p) => PLANES[(PLANES.indexOf(p) + 1) % PLANES.length]);
        break;
      case 'SWIPE_PREV':
        setPlane((p) => PLANES[(PLANES.indexOf(p) - 1 + PLANES.length) % PLANES.length]);
        break;
      case 'HOLD_TOGGLE':
        setPreset((c) => PRESETS[(PRESETS.indexOf(c) + 1) % PRESETS.length]);
        break;
    }
  }, [latestGesture, maxSlices, sterileLocked]);

  // Continuous radial velocity scrubbing
  useEffect(() => {
    if (!continuousControl || sterileLocked || Math.abs(radialVelocityMps) < 0.16) return;
    fracSliceRef.current = Math.max(
      0,
      Math.min(maxSlices - 1, fracSliceRef.current + radialVelocityMps * 0.45)
    );
    setSliceIndex(Math.round(fracSliceRef.current));
  }, [radialVelocityMps, continuousControl, sterileLocked, maxSlices]);

  // Render 2D MRI Slice Canvas
  useEffect(() => {
    const canvas = sliceCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.fillStyle = '#04070D';
    ctx.fillRect(0, 0, cw, ch);

    if (uploadedSlices.length > 0) {
      const safeIdx = Math.min(uploadedSlices.length - 1, Math.max(0, sliceIndex));
      const img = new Image();
      img.onload = () => {
        ctx.fillStyle = '#04070D';
        ctx.fillRect(0, 0, cw, ch);
        const scale = Math.min(cw / img.width, ch / img.height) * zoom;
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
      };
      img.src = uploadedSlices[safeIdx].url;
      return;
    }

    // Reconstruct 128x128 slice from 64x128x128 volume
    const offCanvas = document.createElement('canvas');
    offCanvas.width = 128;
    offCanvas.height = 128;
    const offCtx = offCanvas.getContext('2d');
    if (!offCtx) return;

    const imgData = offCtx.createImageData(128, 128);
    const data = imgData.data;
    const s64 = Math.max(0, Math.min(63, sliceIndex));
    const s128 = Math.max(0, Math.min(127, sliceIndex * 2));

    const low = windowCenter - windowWidth / 2;
    const span = Math.max(1, windowWidth);

    for (let py = 0; py < 128; py++) {
      for (let px = 0; px < 128; px++) {
        let raw = 0;
        if (plane === 'AXIAL') {
          raw = volume[s64 * 128 * 128 + py * 128 + px];
        } else if (plane === 'CORONAL') {
          const z = Math.min(63, Math.floor((127 - py) / 2));
          raw = volume[z * 128 * 128 + s128 * 128 + px];
        } else {
          const z = Math.min(63, Math.floor((127 - py) / 2));
          raw = volume[z * 128 * 128 + px * 128 + s128];
        }

        const norm = Math.max(0, Math.min(1, (raw - low) / span));
        const p = (py * 128 + px) * 4;

        if (preset === 'THERMAL_OR') {
          data[p] = Math.round(Math.min(255, norm * 340));
          data[p + 1] = Math.round(Math.pow(norm, 1.6) * 235);
          data[p + 2] = Math.round(Math.sin(norm * Math.PI) * 190);
        } else if (preset === 'ANGIO_VESSEL') {
          const vBoost = raw > 195 ? 1 : Math.pow(norm, 1.8) * 0.55;
          data[p] = Math.round(vBoost * 40);
          data[p + 1] = Math.round(vBoost * 230);
          data[p + 2] = Math.round(vBoost * 255);
        } else if (preset === 'BONE_CT') {
          const b = raw > 180 ? norm : norm * 0.25;
          const c = Math.round(b * 255);
          data[p] = c;
          data[p + 1] = c;
          data[p + 2] = Math.min(255, Math.round(c * 1.08));
        } else {
          const c = Math.round(norm * 255);
          data[p] = c;
          data[p + 1] = c;
          data[p + 2] = c;
        }
        data[p + 3] = 255;
      }
    }
    offCtx.putImageData(imgData, 0, 0);

    ctx.imageSmoothingEnabled = true;
    const drawSize = Math.min(cw, ch) * 0.88 * zoom;
    const dx = (cw - drawSize) / 2;
    const dy = (ch - drawSize) / 2;
    ctx.drawImage(offCanvas, dx, dy, drawSize, drawSize);

    // Surgical stereotactic crosshair & target distance readout
    const cx = crosshair.x * cw;
    const cy = crosshair.y * ch;
    ctx.strokeStyle = sterileLocked ? '#F59E0B' : 'rgba(0, 229, 255, 0.7)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, ch);
    ctx.moveTo(0, cy);
    ctx.lineTo(cw, cy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.stroke();
  }, [
    volume,
    plane,
    preset,
    sliceIndex,
    zoom,
    windowCenter,
    windowWidth,
    crosshair,
    sterileLocked,
    uploadedSlices,
  ]);

  // Synchronized Three.js 3D Neuro-Vascular Mesh + Live Cutting Plane
  useEffect(() => {
    const container = threeContainerRef.current;
    if (!container) return;

    const width = container.clientWidth || 300;
    const height = container.clientHeight || 280;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.set(2.8, 2.0, 3.2);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0x88ccff, 0.7));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.3);
    dirLight.position.set(4, 6, 5);
    scene.add(dirLight);

    const group = new THREE.Group();
    organGroupRef.current = group;

    // Left & Right Cerebral Hemispheres (gyri displaced icosahedra)
    const makeHemisphere = (sign: number) => {
      const geo = new THREE.IcosahedronGeometry(0.88, 4);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let vx = pos.getX(i) * 0.72;
        const vy = pos.getY(i) * 0.85;
        const vz = pos.getZ(i) * 1.05;
        if (vx * sign < 0) vx *= 0.22;
        const ripple =
          1 + 0.045 * Math.sin(vx * 11 + vy * 9) * Math.cos(vz * 10);
        pos.setXYZ(i, (vx + sign * 0.34) * ripple, vy * ripple, vz * ripple);
      }
      geo.computeVertexNormals();
      return new THREE.Mesh(
        geo,
        new THREE.MeshPhysicalMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.38,
          roughness: 0.25,
          metalness: 0.1,
          wireframe: false,
        })
      );
    };

    group.add(makeHemisphere(-1));
    group.add(makeHemisphere(1));

    // Vascular Lesion ROI Marker
    const roiMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 24, 24),
      new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        emissive: 0xbe123c,
        emissiveIntensity: 0.8,
      })
    );
    roiMesh.position.set(0.36, -0.15, 0.14);
    group.add(roiMesh);

    // Active MRI Slice Cutting Plane
    const planeGeo = new THREE.PlaneGeometry(2.5, 2.5);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x00e5ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.22,
    });
    const sliceMesh = new THREE.Mesh(planeGeo, planeMat);
    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(planeGeo),
      new THREE.LineBasicMaterial({ color: 0x00e5ff })
    );
    sliceMesh.add(border);
    slicePlaneMeshRef.current = sliceMesh;
    group.add(sliceMesh);

    scene.add(group);

    let animId = 0;
    const animate = () => {
      group.rotation.y += 0.0035;
      renderer.render(scene, camera);
      animId = requestAnimationFrame(animate);
    };
    animate();

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 300;
      const h = container.clientHeight || 280;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
    };
  }, []);

  // Update 3D slice cutting plane position & orientation when sliceIndex or plane changes
  useEffect(() => {
    const mesh = slicePlaneMeshRef.current;
    if (!mesh) return;
    const normOffset = ((sliceIndex / Math.max(1, maxSlices - 1)) - 0.5) * 1.65;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    if (plane === 'AXIAL') {
      mesh.rotation.x = Math.PI / 2;
      mesh.position.y = normOffset;
    } else if (plane === 'CORONAL') {
      mesh.position.z = normOffset;
    } else {
      mesh.rotation.y = Math.PI / 2;
      mesh.position.x = normOffset;
    }
  }, [sliceIndex, plane, maxSlices]);

  const handleUploadFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    const sorted = files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const loaded = sorted.map((f) => ({
      name: f.name,
      url: URL.createObjectURL(f),
    }));
    setUploadedSlices(loaded);
    setSliceIndex(Math.floor(loaded.length / 2));
    fracSliceRef.current = Math.floor(loaded.length / 2);
  };

  return (
    <div className="h-full flex flex-col gap-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-sonar-panel border border-sonar-border rounded-xl px-3.5 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-sonar-cyan" />
            Sterile OR Multi-Planar Imaging
          </span>

          <div className="flex items-center bg-sonar-bg rounded-lg p-0.5 border border-sonar-border text-[11px]">
            {PLANES.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlane(p)}
                className={`px-2.5 py-1 rounded-md font-mono transition ${
                  plane === p
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value as ContrastPreset)}
            className="bg-sonar-bg border border-sonar-border rounded-lg px-2.5 py-1 text-xs text-slate-200"
          >
            <option value="BRAIN_T1">T1 Grayscale MRI</option>
            <option value="ANGIO_VESSEL">Vascular Angiography</option>
            <option value="BONE_CT">Cranial Bone Window</option>
            <option value="THERMAL_OR">High-Contrast Thermal OR</option>
          </select>

          <button
            type="button"
            onClick={() => setSterileLocked((s) => !s)}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 transition ${
              sterileLocked
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-sonar-bg text-slate-300 border-sonar-border hover:text-white'
            }`}
          >
            {sterileLocked ? (
              <>
                <Lock className="w-3.5 h-3.5" /> Sterile Freeze ON
              </>
            ) : (
              <>
                <Unlock className="w-3.5 h-3.5" /> Unlocked
              </>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label className="px-2.5 py-1 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-cyan-300 border border-cyan-500/30 cursor-pointer flex items-center gap-1.5">
            <FolderOpen className="w-3.5 h-3.5" />
            Load Scan Stack
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={handleUploadFiles}
              className="hidden"
            />
          </label>
          {uploadedSlices.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setUploadedSlices([]);
                setSliceIndex(32);
              }}
              className="px-2 py-1 rounded-lg text-xs bg-sonar-bg border border-sonar-border text-slate-300 hover:text-white flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" /> Phantom
            </button>
          )}
        </div>
      </div>

      {/* Main Split Viewport */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-3 min-h-[420px]">
        {/* 2D Slice Diagnostic Viewport */}
        <div className="xl:col-span-7 rounded-xl border border-sonar-border bg-[#04070D] relative flex flex-col overflow-hidden">
          <div className="px-3.5 py-2 border-b border-sonar-border/70 flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span>
              {uploadedSlices.length > 0
                ? `SCAN: ${uploadedSlices[sliceIndex]?.name}`
                : `NEURO-PHANTOM 3T · ${plane} RECONSTRUCTION`}
            </span>
            <span className="text-cyan-300">
              SLICE {sliceIndex + 1} / {maxSlices} · WL {windowCenter} / WW {windowWidth}
            </span>
          </div>

          <div className="flex-1 flex items-center justify-center p-2 relative">
            <canvas
              ref={sliceCanvasRef}
              width={460}
              height={420}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setCrosshair({
                  x: (e.clientX - rect.left) / rect.width,
                  y: (e.clientY - rect.top) / rect.height,
                });
              }}
              className="max-w-full max-h-[420px] cursor-crosshair rounded"
            />

            <div className="absolute bottom-3 left-3 text-[10px] font-mono text-slate-400 bg-slate-950/80 px-2 py-1 rounded border border-slate-800 flex items-center gap-2">
              <Crosshair className="w-3 h-3 text-cyan-400" />
              Target Coords: ({((crosshair.x - 0.5) * 180).toFixed(1)} mm,{' '}
              {((crosshair.y - 0.5) * 180).toFixed(1)} mm)
            </div>
          </div>

          {/* Slice Scrubber & Windowing Bar */}
          <div className="px-4 py-2.5 border-t border-sonar-border bg-sonar-panel grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-mono text-slate-400">
                SLICE DEPTH ({sliceIndex + 1}/{maxSlices})
              </span>
              <input
                type="range"
                min={0}
                max={maxSlices - 1}
                value={sliceIndex}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setSliceIndex(v);
                  fracSliceRef.current = v;
                }}
                className="accent-cyan-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-mono text-slate-400">
                WINDOW LEVEL ({windowCenter})
              </span>
              <input
                type="range"
                min={20}
                max={230}
                value={windowCenter}
                onChange={(e) => setWindowCenter(Number(e.target.value))}
                className="accent-cyan-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-mono text-slate-400">
                ZOOM ({zoom.toFixed(2)}x)
              </span>
              <input
                type="range"
                min={0.7}
                max={2.4}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="accent-cyan-400"
              />
            </label>
          </div>
        </div>

        {/* 3D Anatomical Localization & Gesture Legend */}
        <div className="xl:col-span-5 flex flex-col gap-3">
          <div className="flex-1 rounded-xl border border-sonar-border bg-sonar-panel flex flex-col overflow-hidden min-h-[260px]">
            <div className="px-3.5 py-2 border-b border-sonar-border flex items-center justify-between text-[11px] font-mono text-slate-300">
              <span className="flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5 text-cyan-400" />
                3D Stereotactic Slice Plane
              </span>
              <span className="text-rose-400">● Vascular ROI</span>
            </div>
            <div ref={threeContainerRef} className="flex-1 min-h-[230px]" />
          </div>

          <div className="rounded-xl border border-sonar-border bg-sonar-panel p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 mb-2">
              Sterile Touchless Gesture Controls
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="p-2 rounded bg-sonar-bg border border-sonar-border">
                <span className="font-mono text-emerald-400 font-semibold">PUSH / PULL</span>
                <p className="text-slate-400 mt-0.5">Scrub MRI slices forward &amp; back</p>
              </div>
              <div className="p-2 rounded bg-sonar-bg border border-sonar-border">
                <span className="font-mono text-violet-400 font-semibold">SWIPE</span>
                <p className="text-slate-400 mt-0.5">Switch Axial / Coronal / Sagittal</p>
              </div>
              <div className="p-2 rounded bg-sonar-bg border border-sonar-border">
                <span className="font-mono text-cyan-400 font-semibold">AIR-TAP</span>
                <p className="text-slate-400 mt-0.5">Toggle Sterile Slice Freeze Lock</p>
              </div>
              <div className="p-2 rounded bg-sonar-bg border border-sonar-border">
                <span className="font-mono text-sky-400 font-semibold">HOVER HOLD</span>
                <p className="text-slate-400 mt-0.5">Cycle Angiography / Bone / Thermal</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
