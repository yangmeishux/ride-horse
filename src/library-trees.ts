import * as THREE from 'three';
// ProcThreeTree（MIT，源码在 src/vendor/threejs-tree-gen）：程序化生成写实树木和灌木
import { createTree, createMeshLOD, planTreeLODs } from './vendor/threejs-tree-gen/index.js';
import { CANOPY_LAYER } from './canopy-light';
import type { Season } from './season';

// 物种：evergreen 为常绿（冬季不落叶）；autumn 为秋季转色程度（0~1），常绿物种不转色
export interface SpeciesSpec {
  name: string;
  evergreen: boolean;
  autumn: number;
}

// 树种池：阔叶 5 种在前，针叶 3 种在后。每个变体只生成一次，所有同种树共用它的几何与材质，靠实例矩阵区分位置。
export const POOL: SpeciesSpec[] = [
  { name: 'English Oak', evergreen: false, autumn: 0.8 },
  { name: 'Silver Birch', evergreen: false, autumn: 0.7 },
  { name: 'European Beech', evergreen: false, autumn: 0.75 },
  { name: 'Sycamore Maple', evergreen: false, autumn: 0.9 },
  { name: 'Small-leaved Lime', evergreen: false, autumn: 0.6 },
  { name: 'Scots Pine', evergreen: true, autumn: 0 },
  { name: 'Norway Spruce', evergreen: true, autumn: 0 },
  { name: 'European Silver Fir', evergreen: true, autumn: 0 },
];
export const POOL_SIZE = POOL.length;
export const BROAD_COUNT = 5;

// 灌木池：落叶与常绿混合，覆盖林缘常见的灌木
export const SHRUB_POOL: SpeciesSpec[] = [
  { name: 'Common Hazel', evergreen: false, autumn: 0.7 },
  { name: 'Dog Rose', evergreen: false, autumn: 0.6 },
  { name: 'Common Box', evergreen: true, autumn: 0 },
  { name: 'Blackthorn', evergreen: false, autumn: 0.65 },
  { name: 'Common Heather', evergreen: true, autumn: 0 },
  { name: 'Common Lilac', evergreen: false, autumn: 0.5 },
];

// 所有树统一缩放到 9.5 米，所有灌木统一到 1 米，再乘上每个个体自己的大小
const TREE_HEIGHT = 9.5;
const SHRUB_HEIGHT = 1.0;

// 库里 Tree 对象的最小接口（来自 vendor，类型由 JS 推断后仍然较宽，这里只声明用到的字段）
interface LibTree extends THREE.Object3D {
  bounds: THREE.Box3;
  updateWind(seconds: number, amount?: number): void;
}

export interface TreeVariant {
  scale: number; // 高度统一到目标高度的缩放系数
  near: THREE.Group; // LOD0：完整细节（mobile 档位，约 1 万~1.1 万三角面）
  mid: THREE.Group; // LOD2：远景（约 1.5 千~4 千三角面）
  tree: LibTree; // 保留源树，用它驱动风场
}

export interface TreePool {
  season: Season;
  variants: TreeVariant[];
  setWind(seconds: number): void;
}

// 生成一个季节的变体池。秋季的落叶物种转色，冬季的落叶物种变成光秃枝干，常绿物种保持不变。
export function buildPool(specs: SpeciesSpec[], season: Season, targetHeight: number, seedBase: number): TreePool {
  const variants = specs.map((sp, i) => {
    const input: Record<string, unknown> = { species: sp.name, seed: seedBase + i * 17 };
    if (season === 'winter' && !sp.evergreen) input.habit = 'winter';
    if (season === 'autumn' && !sp.evergreen) input.autumn = sp.autumn;
    const tree = createTree(input) as unknown as LibTree;
    const height = Math.max(0.2, tree.bounds.max.y - tree.bounds.min.y);
    const plan = planTreeLODs(tree, { profile: 'mobile', count: 3, system: 'none' }) as unknown as {
      levels: { factor: number }[];
    };
    return {
      scale: targetHeight / height,
      near: createMeshLOD(tree, plan.levels[0].factor),
      mid: createMeshLOD(tree, plan.levels[2].factor),
      tree,
    };
  });
  return {
    season,
    variants,
    setWind(seconds: number) {
      for (const v of variants) v.tree.updateWind(seconds, 0.5);
    },
  };
}

export function buildTreePool(season: Season): TreePool {
  return buildPool(POOL, season, TREE_HEIGHT, 42);
}

export function buildShrubPool(season: Season): TreePool {
  return buildPool(SHRUB_POOL, season, SHRUB_HEIGHT, 900);
}

// 把一档网格（两个子网格：树干和叶子）做成实例化网格。每个实例有自己的矩阵和颜色乘数（色调变化）。
export function instanceLevel(level: THREE.Group, matrices: THREE.Matrix4[], tints: number[]): THREE.Group {
  const out = new THREE.Group();
  const n = matrices.length;
  if (n === 0) return out;
  const color = new THREE.Color();
  level.children.forEach((src, part) => {
    const mesh = src as THREE.Mesh & {
      customDepthMaterial?: THREE.Material;
      customDistanceMaterial?: THREE.Material;
    };
    const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, n);
    for (let i = 0; i < n; i++) {
      inst.setMatrixAt(i, matrices[i]);
      inst.setColorAt(i, color.setScalar(tints[i]));
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.instanceColor!.needsUpdate = true;
    inst.customDepthMaterial = mesh.customDepthMaterial;
    inst.customDistanceMaterial = mesh.customDistanceMaterial;
    inst.renderOrder = mesh.renderOrder;
    inst.castShadow = true;
    inst.receiveShadow = true;
    // 叶子参与林下光斑的遮挡烘焙（见 canopy-light.ts）
    if (part === 1) inst.layers.enable(CANOPY_LAYER);
    out.add(inst);
  });
  return out;
}

// 广告牌图集里的一行：同一个变体的网格（不参与实例化，只用于烘焙）
export function atlasRow(v: TreeVariant): THREE.Group {
  const row = new THREE.Group();
  for (const src of v.near.children) {
    const m = src as THREE.Mesh;
    row.add(new THREE.Mesh(m.geometry, m.material));
  }
  row.scale.setScalar(v.scale);
  return row;
}
