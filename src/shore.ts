import * as THREE from 'three';
import { mulberry32 } from './rng';
import { LAKE, WATERLINE, lakeShape, terrainY } from './terrain';
import type { Season } from './season';
import { buildPool, instanceLevel, SpeciesSpec, TreePool } from './library-trees';

// 湖岸：水边的卵石和岸边的水生植物（香蒲、水葱，来自 ProcThreeTree 库）。
// 位置在一次撒点里确定，所有季节共用同一组位置；每个季节各自建一套网格，切换时只切显示。

// 岸边水生植物：香蒲和水葱（都是挺水植物，高度约 1.6~1.8 米）
const REEDS: SpeciesSpec[] = [
  { name: 'Broadleaf Cattail', evergreen: false, autumn: 0.5 },
  { name: 'Common Bulrush', evergreen: false, autumn: 0.5 },
];
const REED_HEIGHT = 1.9; // 统一到的目标高度（米）
const REED_NEAR = 22; // 离路线 22 米内用完整网格（LOD0），更远用低模

// 卵石颜色：每个季节三种色调，每颗石头取一种
const PEBBLE_COLORS: Record<Season, string[]> = {
  normal: ['#8f8c80', '#7d7a6e', '#a39f92'],
  autumn: ['#8c7a60', '#7a6a52', '#9d8a6c'],
  winter: ['#c8d0d3', '#b3bcc0', '#d6dcdf'],
};

interface Pebble { x: number; y: number; z: number; s: number; rot: number; tone: number }
interface ReedSpot { x: number; z: number; rot: number; plants: { dx: number; dz: number; s: number; tint: number; k: number }[] }

// 在湖岸附近撒点：水线以外、以湖盆外缘为界（略超过水线 1.07 倍的位置），只取高于水面的地方
function sampleShore(seed: number) {
  const rand = mulberry32(seed);
  const pebbles: Pebble[] = [];
  const reeds: ReedSpot[] = [];
  const outer = 1.12;
  const reedOuter = 1.07;

  // 点到湖心的位置（沿方向 θ、归一化距离 ratio）
  const at = (theta: number, ratio: number) => {
    const r = LAKE.r * lakeShape(theta) * ratio;
    return { x: LAKE.x + Math.cos(theta) * r, z: LAKE.z + Math.sin(theta) * r };
  };

  for (let i = 0; i < 520; i++) {
    const theta = rand() * Math.PI * 2;
    const ratio = WATERLINE - 0.01 + rand() * (outer - WATERLINE + 0.01);
    const { x, z } = at(theta, ratio);
    const y = terrainY(x, z);
    if (y < LAKE.level + 0.04) continue; // 水下的不放
    pebbles.push({ x, y, z, s: 0.1 + rand() * 0.2, rot: rand() * Math.PI * 2, tone: rand() });
  }

  for (let i = 0; i < 90; i++) {
    const theta = rand() * Math.PI * 2;
    const ratio = WATERLINE + 0.01 + rand() * (reedOuter - WATERLINE - 0.01);
    const { x, z } = at(theta, ratio);
    if (terrainY(x, z) < LAKE.level + 0.12) continue; // 根在水里的地方不种（会被水面挡住）
    const plants: ReedSpot['plants'] = [];
    const n = 2 + Math.floor(rand() * 3); // 每处 2~4 株，成丛
    for (let k = 0; k < n; k++) {
      plants.push({
        dx: (rand() - 0.5) * 0.9,
        dz: (rand() - 0.5) * 0.9,
        s: 0.8 + rand() * 0.5,
        tint: 0.85 + rand() * 0.3,
        k: rand() < 0.6 ? 0 : 1,
      });
    }
    reeds.push({ x, z, rot: rand() * Math.PI * 2, plants });
  }
  return { pebbles, reeds };
}

function distanceToPath(x: number, z: number, path: THREE.Vector2[]): number {
  let best = Infinity;
  for (const p of path) {
    const d = (p.x - x) ** 2 + (p.y - z) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

export interface Shore {
  group: THREE.Group;
  setSeason(season: Season): void;
  setTime(seconds: number): void;
}

// path：路线采样点（用于判断哪些芦苇离路近，近的用完整网格）
export function createShore(path: THREE.Vector2[]): Shore {
  const { pebbles, reeds } = sampleShore(555);
  const root = new THREE.Group();
  const built = new Map<Season, { group: THREE.Group; pool: TreePool }>();
  let active: { pool: TreePool } | null = null;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  function buildSeason(season: Season) {
    const group = new THREE.Group();

    // 卵石：低面数的多面体，略埋进土里
    const palette = PEBBLE_COLORS[season];
    const stoneGeo = new THREE.IcosahedronGeometry(1, 0);
    const stoneMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0 });
    const stones = new THREE.InstancedMesh(stoneGeo, stoneMat, pebbles.length);
    stones.castShadow = true;
    stones.receiveShadow = true;
    pebbles.forEach((p, i) => {
      dummy.position.set(p.x, p.y - p.s * 0.25, p.z);
      dummy.rotation.set(p.rot, p.rot * 0.7, 0);
      dummy.scale.set(p.s, p.s * 0.6, p.s * 0.85);
      dummy.updateMatrix();
      stones.setMatrixAt(i, dummy.matrix);
      const idx = Math.min(palette.length - 1, Math.floor(p.tone * palette.length));
      stones.setColorAt(i, color.set(palette[idx]));
    });
    stones.instanceMatrix.needsUpdate = true;
    stones.instanceColor!.needsUpdate = true;
    group.add(stones);

    // 芦苇：每个季节一套变体池，按离路线远近分成两档
    const pool = buildPool(REEDS, season, REED_HEIGHT, 1300);
    const n = pool.variants.length;
    const nearM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const nearT = Array.from({ length: n }, () => [] as number[]);
    const midM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const midT = Array.from({ length: n }, () => [] as number[]);
    for (const spot of reeds) {
      const near = distanceToPath(spot.x, spot.z, path) < REED_NEAR;
      for (const p of spot.plants) {
        const x = spot.x + p.dx, z = spot.z + p.dz;
        const v = pool.variants[p.k];
        dummy.position.set(x, terrainY(x, z) - 0.05, z);
        dummy.rotation.set(0, spot.rot + p.dx * 3, 0);
        dummy.scale.setScalar(p.s * v.scale);
        dummy.updateMatrix();
        const m = dummy.matrix.clone();
        if (near) {
          nearM[p.k].push(m);
          nearT[p.k].push(p.tint);
        } else {
          midM[p.k].push(m);
          midT[p.k].push(p.tint);
        }
      }
    }
    pool.variants.forEach((v, k) => {
      group.add(instanceLevel(v.near, nearM[k], nearT[k]));
      group.add(instanceLevel(v.mid, midM[k], midT[k]));
    });

    return { group, pool };
  }

  function setSeason(season: Season) {
    let entry = built.get(season);
    if (!entry) {
      entry = buildSeason(season);
      built.set(season, entry);
      root.add(entry.group);
    }
    for (const [k, v] of built) v.group.visible = k === season;
    active = entry;
  }
  setSeason('normal');

  function setTime(seconds: number) {
    if (active) active.pool.setWind(seconds);
  }

  return { group: root, setSeason, setTime };
}
