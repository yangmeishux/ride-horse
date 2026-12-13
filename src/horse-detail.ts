import * as THREE from 'three';

// 马模型的细分与平滑。
// 原模型每个部件是独立网格（保留骨骼关节和贴图），面数偏少，轮廓呈棱角。
// 这里对每个部件做中点细分，再用 Taubin 平滑（先收缩再膨胀，基本不改变体积），
// 最后重新计算平滑法线。拓扑按位置合并，UV 按每个三角形的角保留，所以贴图接缝不会错位。

interface Corner { p: number; u: number; v: number }
type Tri = [Corner, Corner, Corner];

function subdivide(positions: number[], tris: Tri[]): Tri[] {
  const cache = new Map<string, number>();
  const midIndex = (a: number, b: number): number => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const id = positions.length / 3;
    positions.push(
      (positions[a * 3] + positions[b * 3]) / 2,
      (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2,
      (positions[a * 3 + 2] + positions[b * 3 + 2]) / 2
    );
    cache.set(key, id);
    return id;
  };
  const mid = (A: Corner, B: Corner): Corner => ({
    p: midIndex(A.p, B.p),
    u: (A.u + B.u) / 2,
    v: (A.v + B.v) / 2
  });

  const out: Tri[] = [];
  for (const [a, b, c] of tris) {
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    out.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
  }
  return out;
}

// Taubin 平滑：先用正系数（收缩 + 平滑），再用负系数（膨胀回来）。边界顶点固定不动。
function taubinSmooth(positions: number[], tris: Tri[], steps: number) {
  const n = positions.length / 3;
  const neighbors: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const edgeUse = new Map<string, number>();
  for (const t of tris) {
    for (let i = 0; i < 3; i++) {
      const a = t[i].p, b = t[(i + 1) % 3].p;
      if (a === b) continue;
      neighbors[a].add(b);
      neighbors[b].add(a);
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
    }
  }
  const boundary = new Uint8Array(n);
  for (const [key, count] of edgeUse) {
    if (count !== 1) continue;
    const [a, b] = key.split('_').map(Number);
    boundary[a] = 1;
    boundary[b] = 1;
  }

  const step = (factor: number) => {
    const next = positions.slice();
    for (let i = 0; i < n; i++) {
      if (boundary[i] || neighbors[i].size === 0) continue;
      let ax = 0, ay = 0, az = 0;
      for (const j of neighbors[i]) {
        ax += positions[j * 3];
        ay += positions[j * 3 + 1];
        az += positions[j * 3 + 2];
      }
      const k = neighbors[i].size;
      next[i * 3] = positions[i * 3] + factor * (ax / k - positions[i * 3]);
      next[i * 3 + 1] = positions[i * 3 + 1] + factor * (ay / k - positions[i * 3 + 1]);
      next[i * 3 + 2] = positions[i * 3 + 2] + factor * (az / k - positions[i * 3 + 2]);
    }
    for (let i = 0; i < positions.length; i++) positions[i] = next[i];
  };
  for (let s = 0; s < steps; s++) {
    step(0.5);
    step(-0.53);
  }
}

export function refineGeometry(source: THREE.BufferGeometry, levels: number, smoothSteps: number): THREE.BufferGeometry {
  const geo = source.index ? source.toNonIndexed() : source;
  const srcPos = geo.getAttribute('position') as THREE.BufferAttribute;
  const srcUv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;

  // 按位置合并顶点；每个角保留自己的 UV
  const keyToIndex = new Map<string, number>();
  const positions: number[] = [];
  const tris: Tri[] = [];
  const corner = (i: number): Corner => {
    const x = srcPos.getX(i), y = srcPos.getY(i), z = srcPos.getZ(i);
    const key = `${x.toFixed(5)},${y.toFixed(5)},${z.toFixed(5)}`;
    let p = keyToIndex.get(key);
    if (p === undefined) {
      p = positions.length / 3;
      positions.push(x, y, z);
      keyToIndex.set(key, p);
    }
    return { p, u: srcUv ? srcUv.getX(i) : 0, v: srcUv ? srcUv.getY(i) : 0 };
  };
  for (let i = 0; i < srcPos.count; i += 3) {
    tris.push([corner(i), corner(i + 1), corner(i + 2)]);
  }

  let current = tris;
  for (let level = 0; level < levels; level++) {
    current = subdivide(positions, current);
    taubinSmooth(positions, current, smoothSteps);
  }

  // 输出非索引几何：每个角的位置、UV，以及按顶点面积加权平均得到的平滑法线
  const normals = new Float64Array(positions.length);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  for (const [c0, c1, c2] of current) {
    a.fromArray(positions, c0.p * 3);
    b.fromArray(positions, c1.p * 3);
    c.fromArray(positions, c2.p * 3);
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    fn.crossVectors(e1, e2); // 长度即两倍面积，天然是面积加权
    for (const k of [c0.p, c1.p, c2.p]) {
      normals[k * 3] += fn.x;
      normals[k * 3 + 1] += fn.y;
      normals[k * 3 + 2] += fn.z;
    }
  }

  const count = current.length * 3;
  const outPos = new Float32Array(count * 3);
  const outNrm = new Float32Array(count * 3);
  const outUv = new Float32Array(count * 2);
  let w = 0;
  for (const tri of current) {
    for (const co of tri) {
      const p = co.p;
      let nx = normals[p * 3], ny = normals[p * 3 + 1], nz = normals[p * 3 + 2];
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      outPos.set([positions[p * 3], positions[p * 3 + 1], positions[p * 3 + 2]], w * 3);
      outNrm.set([nx, ny, nz], w * 3);
      outUv.set([co.u, co.v], w * 2);
      w++;
    }
  }

  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  result.setAttribute('normal', new THREE.BufferAttribute(outNrm, 3));
  result.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

// 对模型里的每个网格做细分；返回网格数量
export function refineHorse(model: THREE.Object3D, levels = 2, smoothSteps = 2): number {
  let count = 0;
  model.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const old = mesh.geometry;
    mesh.geometry = refineGeometry(old, levels, smoothSteps);
    old.dispose();
    count++;
  });
  return count;
}

// 马毛的材质：替换为带丝绒光泽（sheen）的物理材质，保留颜色、贴图和法线，名字仍为 HorseCoat
// （毛色控制器按这个名字找材质）。光泽柔和，接近真实马毛在侧光下的样子。
export function tuneHorseCoat(model: THREE.Object3D): number {
  let count = 0;
  model.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !(mesh.material instanceof THREE.MeshStandardMaterial)) return;
    const old = mesh.material;
    if (old.name !== 'HorseCoat') return;
    const coat = new THREE.MeshPhysicalMaterial({
      name: 'HorseCoat',
      color: old.color.clone(),
      map: old.map,
      normalMap: old.normalMap,
      normalScale: old.normalScale.clone(),
      roughness: Math.min(0.62, old.roughness),
      roughnessMap: old.roughnessMap,
      metalness: 0,
      metalnessMap: old.metalnessMap,
      sheen: 0.45,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color('#d8a57a'),
      specularIntensity: 0.6
    });
    mesh.material = coat;
    old.dispose();
    count++;
  });
  return count;
}
