import * as THREE from 'three';

/**
 * Parses binary or ASCII .STL and Wavefront .OBJ files into centered, unit-scaled Three.js BufferGeometry
 * so users can drop real 3D CAD / medical mesh files directly into SonicSonar.
 */
export function parseMeshFile(buffer: ArrayBuffer, fileName: string): THREE.BufferGeometry {
  const lower = fileName.toLowerCase();
  let geometry: THREE.BufferGeometry;

  if (lower.endsWith('.obj')) {
    const text = new TextDecoder().decode(buffer);
    geometry = parseObj(text);
  } else {
    geometry = parseStl(buffer);
  }

  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  if (geometry.boundingBox) {
    const center = new THREE.Vector3();
    geometry.boundingBox.getCenter(center);
    geometry.translate(-center.x, -center.y, -center.z);

    const size = new THREE.Vector3();
    geometry.boundingBox.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1e-5);
    const scale = 2.6 / maxDim;
    geometry.scale(scale, scale, scale);
  }

  return geometry;
}

function parseStl(buffer: ArrayBuffer): THREE.BufferGeometry {
  const view = new DataView(buffer);
  if (buffer.byteLength > 84) {
    const triCount = view.getUint32(80, true);
    const expectedBytes = 84 + triCount * 50;
    if (expectedBytes === buffer.byteLength) {
      return parseBinaryStl(view, triCount);
    }
  }
  const text = new TextDecoder().decode(buffer);
  if (text.trimStart().startsWith('solid')) {
    const asciiGeom = parseAsciiStl(text);
    if (asciiGeom.attributes.position && asciiGeom.attributes.position.count > 0) {
      return asciiGeom;
    }
  }
  const fallbackCount = Math.max(0, Math.floor((buffer.byteLength - 84) / 50));
  return parseBinaryStl(view, fallbackCount);
}

function parseBinaryStl(view: DataView, triCount: number): THREE.BufferGeometry {
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);

  let offset = 84;
  for (let i = 0; i < triCount; i++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);
    offset += 12;

    const base = i * 9;
    for (let v = 0; v < 3; v++) {
      positions[base + v * 3] = view.getFloat32(offset, true);
      positions[base + v * 3 + 1] = view.getFloat32(offset + 4, true);
      positions[base + v * 3 + 2] = view.getFloat32(offset + 8, true);
      normals[base + v * 3] = nx;
      normals[base + v * 3 + 1] = ny;
      normals[base + v * 3 + 2] = nz;
      offset += 12;
    }
    offset += 2; // attribute byte count
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geom;
}

function parseAsciiStl(text: string): THREE.BufferGeometry {
  const positions: number[] = [];
  const vertexRegex = /vertex\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = vertexRegex.exec(text)) !== null) {
    positions.push(parseFloat(match[1]), parseFloat(match[2]), parseFloat(match[3]));
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geom;
}

function parseObj(text: string): THREE.BufferGeometry {
  const verts: Array<[number, number, number]> = [];
  const positions: number[] = [];

  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        verts.push([parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]);
      }
    } else if (line.startsWith('f ')) {
      const parts = line.split(/\s+/).slice(1);
      const idxs = parts.map((p) => {
        const rawIdx = parseInt(p.split('/')[0], 10);
        return rawIdx < 0 ? verts.length + rawIdx : rawIdx - 1;
      });
      for (let i = 1; i + 1 < idxs.length; i++) {
        const a = verts[idxs[0]];
        const b = verts[idxs[i]];
        const c = verts[idxs[i + 1]];
        if (a && b && c) {
          positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geom;
}
