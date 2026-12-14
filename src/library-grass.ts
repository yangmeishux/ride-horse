import * as THREE from 'three';
// ProcThreeTree 的草叶（MIT，见 src/vendor/threejs-tree-gen）：每根草有真实的长短、朝向和弯曲，自带风场
import { groundSettings } from './vendor/threejs-tree-gen/index.js';
import { grassGeometry, grassMaterial } from './vendor/threejs-tree-gen/grass.js';
import type { Season } from './season';

// 草地按 6 米见方的块铺设：每块是一个模板（几何 + 材质），同一季节共 3 种近景模板（密度高）和 3 种远景模板（密度低）
export const GRASS_TILE = 6;
// 实例按 24 米分组，同一组的实例共用一个网格，离开视野时整组一起被剔除
const CHUNK = 24;
const TEMPLATES = 3;

const SEASON_STYLE: Record<Season, Record<string, unknown>> = {
  normal: { preset: 'meadow' },
  autumn: { preset: 'pasture' },
  winter: { preset: 'pasture', dryness: 0.95 },
};
// 近景：库的 balanced 档，密度 4 个草簇/平方米；远景：mobile 档，密度 6（三角面少）
const NEAR_TUNE = { quality: 'balanced', density: 4 };
const FAR_TUNE = { quality: 'mobile', density: 6 };

// 冬季草色略暗、偏灰，其他季节保持原色
const WINTER_TINT = 0.82;

export interface GrassCell {
  x: number;
  z: number;
  y: number; // 块的地面高度
  near: boolean; // 近景（高密度）还是远景（低密度）
  hash: number; // 0~1，决定用哪个模板
  rot: number; // 绕 y 轴的旋转（弧度）
}

type GrassMaterial = THREE.MeshStandardMaterial & { updateWind(seconds: number, strength?: number): void };
interface Template {
  geo: THREE.BufferGeometry;
  mat: GrassMaterial;
}

export interface GrassField {
  group: THREE.Group;
  setWind(seconds: number): void;
}

function makeTemplates(season: Season, near: boolean): Template[] {
  return Array.from({ length: TEMPLATES }, (_, k) => {
    const input = {
      ...SEASON_STYLE[season],
      ...(near ? NEAR_TUNE : FAR_TUNE),
      size: GRASS_TILE,
      seed: 300 + k * 31 + (near ? 0 : 7),
    };
    const p = groundSettings(input);
    return {
      geo: grassGeometry(input),
      mat: grassMaterial(p) as GrassMaterial,
    };
  });
}

// 为一个季节生成整片草地：cells 为所有要铺草的块（已经排除路面和地标）
export function createGrassField(season: Season, cells: GrassCell[]): GrassField {
  const near = makeTemplates(season, true);
  const far = makeTemplates(season, false);
  const group = new THREE.Group();
  const buckets = new Map<string, { tpl: Template; mats: THREE.Matrix4[] }>();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);

  for (const c of cells) {
    const list = c.near ? near : far;
    const k = Math.min(TEMPLATES - 1, Math.floor(c.hash * TEMPLATES));
    const key = `${c.near ? 'n' : 'f'}${k}:${Math.floor(c.x / CHUNK)}:${Math.floor(c.z / CHUNK)}`;
    let b = buckets.get(key);
    if (!b) {
      b = { tpl: list[k], mats: [] };
      buckets.set(key, b);
    }
    pos.set(c.x, c.y, c.z);
    quat.setFromAxisAngle(up, c.rot);
    b.mats.push(new THREE.Matrix4().compose(pos, quat, scale));
  }

  const tint = new THREE.Color().setScalar(season === 'winter' ? WINTER_TINT : 1);
  for (const b of buckets.values()) {
    const inst = new THREE.InstancedMesh(b.tpl.geo, b.tpl.mat, b.mats.length);
    b.mats.forEach((m, i) => {
      inst.setMatrixAt(i, m);
      inst.setColorAt(i, tint);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.instanceColor!.needsUpdate = true;
    inst.receiveShadow = true;
    group.add(inst);
  }

  const mats = [...near, ...far].map(t => t.mat);
  return {
    group,
    setWind(seconds: number) {
      for (const m of mats) m.updateWind(seconds);
    },
  };
}
