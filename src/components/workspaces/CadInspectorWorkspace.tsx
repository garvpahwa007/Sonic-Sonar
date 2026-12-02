'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Box,
  Expand,
  FolderUp,
  Grid,
  RotateCw,
  Scissors,
} from 'lucide-react';
import { parseMeshFile } from '@/lib/sonicsonar/stl-obj-parser';
import { GestureEvent } from '@/lib/sonicsonar/types';

interface CadInspectorWorkspaceProps {
  latestGesture: GestureEvent | null;
  radialVelocityMps: number;
  continuousControl: boolean;
}

type BuiltinAssembly = 'TRANSDUCER_ARRAY' | 'TURBINE_ROTOR' | 'CUSTOM_MESH';
type ShaderMode = 'METALLIC_PBR' | 'CAD_WIREFRAME' | 'SONAR_XRAY';

const SHADER_MODES: ShaderMode[] = ['METALLIC_PBR', 'CAD_WIREFRAME', 'SONAR_XRAY'];

export const CadInspectorWorkspace: React.FC<CadInspectorWorkspaceProps> = ({
  latestGesture,
  radialVelocityMps,
  continuousControl,
}) => {
  const [assembly, setAssembly] = useState<BuiltinAssembly>('TRANSDUCER_ARRAY');
  const [shaderMode, setShaderMode] = useState<ShaderMode>('METALLIC_PBR');
  const [explodeFactor, setExplodeFactor] = useState<number>(0); // 0..1
  const [cameraDist, setCameraDist] = useState<number>(5.4);
  const [orbitAngle, setOrbitAngle] = useState<number>(0.6);
  const [autoSpin, setAutoSpin] = useState<boolean>(true);
  const [clipEnabled, setClipEnabled] = useState<boolean>(false);
  const [customStats, setCustomStats] = useState<{
    name: string;
    triangles: number;
  } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const customGeomRef = useRef<THREE.BufferGeometry | null>(null);
  const lastGestureIdRef = useRef<string | null>(null);

  // Refs read inside animation loop
  const stateRef = useRef({
    explodeFactor,
    cameraDist,
    orbitAngle,
    autoSpin,
    clipEnabled,
    shaderMode,
  });
  stateRef.current = {
    explodeFactor,
    cameraDist,
    orbitAngle,
    autoSpin,
    clipEnabled,
    shaderMode,
  };

  // Handle ultrasonic gestures
  useEffect(() => {
    if (!latestGesture || latestGesture.id === lastGestureIdRef.current) return;
    lastGestureIdRef.current = latestGesture.id;

    switch (latestGesture.type) {
      case 'PUSH':
        setCameraDist((d) => Math.max(2.4, d - 0.8));
        break;
      case 'PULL':
        setCameraDist((d) => Math.min(9.5, d + 0.8));
        break;
      case 'AIR_TAP':
        setExplodeFactor((e) => (e > 0.4 ? 0 : 1));
        break;
      case 'SWIPE_NEXT':
        setOrbitAngle((a) => a + Math.PI / 3);
        break;
      case 'SWIPE_PREV':
        setOrbitAngle((a) => a - Math.PI / 3);
        break;
      case 'HOLD_TOGGLE':
        setShaderMode((m) => SHADER_MODES[(SHADER_MODES.indexOf(m) + 1) % SHADER_MODES.length]);
        break;
    }
  }, [latestGesture]);

  // Continuous radial velocity smooth zoom
  useEffect(() => {
    if (!continuousControl || Math.abs(radialVelocityMps) < 0.14) return;
    setCameraDist((d) => Math.max(2.3, Math.min(9.8, d - radialVelocityMps * 0.16)));
  }, [radialVelocityMps, continuousControl]);

  // Build & render Three.js CAD scene
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 440;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.localClippingEnabled = true;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Engineering studio grid & lighting
    const grid = new THREE.GridHelper(10, 20, 0x1e2d47, 0x0f172a);
    grid.position.y = -1.65;
    scene.add(grid);

    scene.add(new THREE.AmbientLight(0x94a3b8, 0.85));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    keyLight.position.set(5, 8, 6);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x00e5ff, 0.9);
    rimLight.position.set(-5, 3, -5);
    scene.add(rimLight);

    const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.15);

    const rootGroup = new THREE.Group();
    const explodeParts: Array<{ mesh: THREE.Object3D; basePos: THREE.Vector3; dir: THREE.Vector3 }> =
      [];

    const makeMat = (hex: number) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        metalness: 0.65,
        roughness: 0.28,
        clippingPlanes: stateRef.current.clipEnabled ? [clipPlane] : [],
      });

    if (assembly === 'CUSTOM_MESH' && customGeomRef.current) {
      const mesh = new THREE.Mesh(customGeomRef.current, makeMat(0x38bdf8));
      rootGroup.add(mesh);
      explodeParts.push({
        mesh,
        basePos: new THREE.Vector3(0, 0, 0),
        dir: new THREE.Vector3(0, 0, 0),
      });
    } else if (assembly === 'TRANSDUCER_ARRAY') {
      // Layer 1: Machined CNC Aluminum Chassis Base
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(1.45, 1.55, 0.35, 48),
        makeMat(0x334155)
      );
      base.position.y = -0.75;
      rootGroup.add(base);
      explodeParts.push({
        mesh: base,
        basePos: base.position.clone(),
        dir: new THREE.Vector3(0, -0.95, 0),
      });

      // Layer 2: Copper DSP Driver PCB
      const pcb = new THREE.Mesh(
        new THREE.CylinderGeometry(1.32, 1.32, 0.08, 48),
        makeMat(0x059669)
      );
      pcb.position.y = -0.35;
      rootGroup.add(pcb);
      explodeParts.push({
        mesh: pcb,
        basePos: pcb.position.clone(),
        dir: new THREE.Vector3(0, -0.35, 0),
      });

      // Layer 3: 19+1 Ultrasonic Piezoelectric Transducer Capsules
      const ringRadii = [0, 0.45, 0.9];
      const ringCounts = [1, 6, 12];
      ringRadii.forEach((rad, rIdx) => {
        const count = ringCounts[rIdx];
        for (let i = 0; i < count; i++) {
          const theta = (i / count) * Math.PI * 2;
          const x = Math.cos(theta) * rad;
          const z = Math.sin(theta) * rad;
          const cap = new THREE.Mesh(
            new THREE.CylinderGeometry(0.14, 0.14, 0.28, 24),
            makeMat(0x00e5ff)
          );
          cap.position.set(x, 0.0, z);
          rootGroup.add(cap);
          explodeParts.push({
            mesh: cap,
            basePos: cap.position.clone(),
            dir: new THREE.Vector3(x * 0.45, 0.35 + rIdx * 0.12, z * 0.45),
          });
        }
      });

      // Layer 4: Acoustic Waveguide Horn Shroud
      const shroud = new THREE.Mesh(
        new THREE.TorusGeometry(1.38, 0.12, 20, 64),
        makeMat(0x94a3b8)
      );
      shroud.rotation.x = Math.PI / 2;
      shroud.position.y = 0.42;
      rootGroup.add(shroud);
      explodeParts.push({
        mesh: shroud,
        basePos: shroud.position.clone(),
        dir: new THREE.Vector3(0, 1.05, 0),
      });
    } else {
      // High-Bypass Aero Turbine Rotor Assembly
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.28, 2.4, 32),
        makeMat(0x64748b)
      );
      shaft.rotation.z = Math.PI / 2;
      rootGroup.add(shaft);
      explodeParts.push({
        mesh: shaft,
        basePos: shaft.position.clone(),
        dir: new THREE.Vector3(0, 0, 0),
      });

      const noseCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.52, 0.85, 36),
        makeMat(0x00e5ff)
      );
      noseCone.rotation.z = -Math.PI / 2;
      noseCone.position.x = 1.35;
      rootGroup.add(noseCone);
      explodeParts.push({
        mesh: noseCone,
        basePos: noseCone.position.clone(),
        dir: new THREE.Vector3(1.1, 0, 0),
      });

      // 18 Titanium Fan Blades
      for (let i = 0; i < 18; i++) {
        const angle = (i / 18) * Math.PI * 2;
        const blade = new THREE.Mesh(
          new THREE.BoxGeometry(0.08, 1.15, 0.28),
          makeMat(0x38bdf8)
        );
        const r = 0.82;
        blade.position.set(0.35, Math.cos(angle) * r, Math.sin(angle) * r);
        blade.rotation.x = angle;
        blade.rotation.y = 0.38;
        rootGroup.add(blade);
        explodeParts.push({
          mesh: blade,
          basePos: blade.position.clone(),
          dir: new THREE.Vector3(0.25, Math.cos(angle) * 0.65, Math.sin(angle) * 0.65),
        });
      }

      // Outer Nacelle Ring
      const casing = new THREE.Mesh(
        new THREE.CylinderGeometry(1.52, 1.42, 1.1, 48, 1, true),
        new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          metalness: 0.7,
          roughness: 0.3,
          side: THREE.DoubleSide,
        })
      );
      casing.rotation.z = Math.PI / 2;
      casing.position.x = 0.2;
      rootGroup.add(casing);
      explodeParts.push({
        mesh: casing,
        basePos: casing.position.clone(),
        dir: new THREE.Vector3(-1.15, 0, 0),
      });
    }

    scene.add(rootGroup);

    let currentExplode = stateRef.current.explodeFactor;
    let currentDist = stateRef.current.cameraDist;
    let currentAngle = stateRef.current.orbitAngle;
    let animId = 0;

    const animate = () => {
      const st = stateRef.current;
      currentExplode += (st.explodeFactor - currentExplode) * 0.1;
      currentDist += (st.cameraDist - currentDist) * 0.12;
      if (st.autoSpin) {
        currentAngle += 0.005;
      } else {
        currentAngle += (st.orbitAngle - currentAngle) * 0.1;
      }

      for (const item of explodeParts) {
        item.mesh.position.copy(item.basePos).addScaledVector(item.dir, currentExplode);
        if (item.mesh instanceof THREE.Mesh) {
          const mat = item.mesh.material as THREE.MeshStandardMaterial;
          mat.wireframe = st.shaderMode === 'CAD_WIREFRAME';
          mat.transparent = st.shaderMode === 'SONAR_XRAY';
          mat.opacity = st.shaderMode === 'SONAR_XRAY' ? 0.42 : 1.0;
          mat.clippingPlanes = st.clipEnabled ? [clipPlane] : [];
        }
      }

      camera.position.set(
        Math.cos(currentAngle) * currentDist,
        currentDist * 0.42,
        Math.sin(currentAngle) * currentDist
      );
      camera.lookAt(0, 0, 0);

      renderer.render(scene, camera);
      animId = requestAnimationFrame(animate);
    };
    animate();

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 640;
      const h = container.clientHeight || 440;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
    };
  }, [assembly, customStats]);

  const handleCadFileDrop = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      const geom = parseMeshFile(buf, file.name);
      const triCount = Math.floor((geom.attributes.position?.count ?? 0) / 3);
      customGeomRef.current = geom;
      setCustomStats({ name: file.name, triangles: triCount });
      setAssembly('CUSTOM_MESH');
    } catch {
      // ignore invalid mesh
    }
  };

  return (
    <div className="h-full flex flex-col gap-3">
      {/* CAD Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-sonar-panel border border-sonar-border rounded-xl px-3.5 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Box className="w-4 h-4 text-sonar-cyan" />
            3D CAD &amp; Mesh Inspector
          </span>

          <select
            value={assembly}
            onChange={(e) => setAssembly(e.target.value as BuiltinAssembly)}
            className="bg-sonar-bg border border-sonar-border rounded-lg px-2.5 py-1 text-xs text-slate-200"
          >
            <option value="TRANSDUCER_ARRAY">Ultrasonic Phased Array</option>
            <option value="TURBINE_ROTOR">Aero Turbine Rotor</option>
            {customStats && (
              <option value="CUSTOM_MESH">
                Loaded: {customStats.name} ({customStats.triangles.toLocaleString()} tris)
              </option>
            )}
          </select>

          <button
            type="button"
            onClick={() => setExplodeFactor((e) => (e > 0.4 ? 0 : 1))}
            className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1 transition ${
              explodeFactor > 0.4
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-sonar-bg text-slate-300 border-sonar-border hover:text-white'
            }`}
          >
            <Expand className="w-3.5 h-3.5" /> Explode (Air-Tap)
          </button>

          <button
            type="button"
            onClick={() =>
              setShaderMode(
                (m) => SHADER_MODES[(SHADER_MODES.indexOf(m) + 1) % SHADER_MODES.length]
              )
            }
            className="px-2.5 py-1 rounded-lg text-xs bg-sonar-bg text-slate-300 border border-sonar-border hover:text-white flex items-center gap-1"
          >
            <Grid className="w-3.5 h-3.5 text-cyan-400" /> {shaderMode.replace('_', ' ')}
          </button>

          <button
            type="button"
            onClick={() => setClipEnabled((c) => !c)}
            className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1 transition ${
              clipEnabled
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-sonar-bg text-slate-300 border-sonar-border hover:text-white'
            }`}
          >
            <Scissors className="w-3.5 h-3.5" /> Section Cut
          </button>

          <button
            type="button"
            onClick={() => setAutoSpin((s) => !s)}
            className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1 transition ${
              autoSpin
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-sonar-bg text-slate-400 border-sonar-border'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5" /> Turntable
          </button>
        </div>

        <label className="px-3 py-1 rounded-lg text-xs font-medium bg-sonar-surface hover:bg-slate-800 text-cyan-300 border border-cyan-500/30 cursor-pointer flex items-center gap-1.5">
          <FolderUp className="w-3.5 h-3.5" />
          Open .STL / .OBJ
          <input
            type="file"
            accept=".stl,.obj"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleCadFileDrop(f);
            }}
            className="hidden"
          />
        </label>
      </div>

      {/* 3D WebGL Viewport (supports Drag & Drop .STL / .OBJ) */}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) handleCadFileDrop(f);
        }}
        className="flex-1 rounded-xl border border-sonar-border bg-gradient-to-b from-[#070B14] to-[#04070D] relative overflow-hidden min-h-[430px] flex flex-col"
      >
        <div ref={viewportRef} className="flex-1 w-full h-full min-h-[380px]" />

        <div className="absolute top-3 left-3 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-sonar-border text-[11px] font-mono text-slate-300 space-y-0.5">
          <div>CAMERA DIST: {cameraDist.toFixed(2)} m · EXPLODE: {(explodeFactor * 100).toFixed(0)}%</div>
          <div className="text-slate-400">
            Drop any <span className="text-cyan-300">.STL</span> or{' '}
            <span className="text-cyan-300">.OBJ</span> file onto canvas to inspect hands-free
          </div>
        </div>

        <div className="px-4 py-2.5 bg-sonar-panel/95 border-t border-sonar-border grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div>
            <span className="font-mono text-emerald-400 font-semibold">PUSH / PULL:</span>{' '}
            <span className="text-slate-400">Dolly Zoom In / Out</span>
          </div>
          <div>
            <span className="font-mono text-cyan-400 font-semibold">AIR-TAP:</span>{' '}
            <span className="text-slate-400">Toggle Exploded View</span>
          </div>
          <div>
            <span className="font-mono text-violet-400 font-semibold">SWIPE:</span>{' '}
            <span className="text-slate-400">Orbit 60° Step</span>
          </div>
          <div>
            <span className="font-mono text-sky-400 font-semibold">HOVER HOLD:</span>{' '}
            <span className="text-slate-400">PBR / Wireframe / X-Ray</span>
          </div>
        </div>
      </div>
    </div>
  );
};
