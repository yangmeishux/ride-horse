import * as THREE from 'three';
import { mulberry32 } from './rng';
import { terrainY } from './terrain';
import { SEASONS, Season } from './season';
import { makeNoiseTexture } from './textures';
import { applyWind, setWindTime } from './wind';
import { BillboardTree, createAtlasTarget, createBillboards, renderAtlas } from './billboard';
import {
  BROAD_COUNT,
  POOL_SIZE,
  SHRUB_POOL,
  TreePool,
  atlasRow,
  buildShrubPool,
  buildTreePool,
  instanceLevel,
} from './library-trees';
import { GRASS_TILE, GrassCell, GrassField, createGrassField } from './library-grass';

const EXTENT = 260; // 植被分布范围（米）

interface Plant { x: number; z: number; s: number; rot: number; tint: number; variant: number; pine?: boolean }

// 离路线 60 米以内的树用 3D 模型（近处 22 米内用 LOD0，22~60 米用 LOD2），更远的树改用广告牌
const NEAR_DIST = 22;
const BILLBOARD_DIST = 60;

// 草地：路边 8 米以内、30 米以外仍用原来的程序化草丛；8~30 米之间用库的草叶块（14 米内为近景高密度）。
// 8 米是按块中心算的：6 米见方的块边缘最多离中心 4.2 米，所以块的边缘至少离路中心 3.8 米，不会盖住路面（路面淡出边约 3 米）。
const GRASS_CLEAR = 8;
const GRASS_DIST = 30;
const GRASS_NEAR = 14;

// 路边的植被不用硬边界：距路中心 clear 米以内，越靠近路越不容易长出植被，
// 从完全没有渐变到正常长草，中间是概率过渡，边界看不出一条线。
function nearPathReject(d: number, clear: number, rand: () => number): boolean {
  if (d >= clear) return false;
  const t = Math.min(1, Math.max(0, (d / clear - 0.3) / 0.7));
  const keep = t * t * (3 - 2 * t); // smoothstep
  return rand() > keep;
}

function distanceToPath(x: number, z: number, path: THREE.Vector2[]): number {
  let best = Infinity;
  for (const p of path) {
    const d = (p.x - x) ** 2 + (p.y - z) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// 位置哈希（0~1）：树种等确定性选择用，不消耗随机数，所以不影响原来的撒点序列
const hash01 = (x: number, z: number) => {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

// 草簇（程序化草丛，只用于路边和远处）：5 片斜向生长的草叶组成一簇
function grassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const blades = 5;
  for (let b = 0; b < blades; b++) {
    const angle = (b / blades) * Math.PI * 2 + b * 0.37;
    const lean = 0.14 + 0.08 * (b % 2);
    const height = 0.4 + 0.12 * ((b * 7) % 3) / 2;
    const cx = Math.cos(angle), cz = Math.sin(angle);
    const px = -cz * 0.04, pz = cx * 0.04; // 叶片宽度方向
    positions.push(px, 0, pz, -px, 0, -pz, cx * lean, height, cz * lean);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

// 倒木：横放的圆柱（沿 X 方向），中心在地面以上一点
function logGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.28, 0.3, 4, 8)
    .rotateZ(Math.PI / 2)
    .translate(0, 0.28, 0);
}

// 每个实例的根部世界坐标：风从根部开始计算摆动，根部不动、越高摆动越大
function baseArray(list: { x: number; z: number }[], perItem = 1): Float32Array {
  const out = new Float32Array(list.length * perItem * 3);
  let k = 0;
  for (const p of list) {
    for (let r = 0; r < perItem; r++) {
      out[k++] = p.x;
      out[k++] = terrainY(p.x, p.z);
      out[k++] = p.z;
    }
  }
  return out;
}

// 把根部坐标挂到几何体上（wind.ts 的着色器读取 aWindBase）
function windAttr(mesh: THREE.InstancedMesh, bases: Float32Array) {
  mesh.geometry.setAttribute('aWindBase', new THREE.InstancedBufferAttribute(bases, 3));
}

// 林地（树 + 灌木 + 草 + 野花 + 落叶）。用固定种子撒点：密度由低频函数控制，形成疏密不一的林地和空地。
// reserved：湖和厩舎等地标占用的区域，里面不种树和草。
// 树、灌木和草都来自 ProcThreeTree 库（见 library-trees.ts / library-grass.ts），每个季节一套，切换时只显示对应的一套。
// 返回的 setSeason 只切换显示和颜色，不会重新撒点。
export function createScenery(
  path: THREE.Vector2[],
  reserved: (x: number, z: number) => boolean,
  opts: { renderer: THREE.WebGLRenderer; sunOffset: THREE.Vector3; scene: THREE.Scene }
) {
  const rand = mulberry32(20261212);

  // 树的撒点：与之前相同，保证其余植被的随机序列不变
  const trees: Plant[] = [];
  for (let i = 0; i < 2900; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    const density = 0.5 + 0.5 * Math.sin(x * 0.021 + 1.1) * Math.cos(z * 0.026 - 0.4);
    if (rand() > density * 0.9 + 0.1) continue;
    if (nearPathReject(distanceToPath(x, z, path), 10, rand)) continue; // 树离路远一点，过渡是渐变的
    if (reserved(x, z)) continue;
    const tint = 0.85 + rand() * 0.3;
    trees.push({ x, z, s: 0.8 + rand() * 0.7, rot: rand() * Math.PI * 2, tint, variant: 0, pine: hash01(x, z) < 0.3 });
  }

  // 每棵树属于变体池里的哪一种：针叶 3 种、阔叶 5 种，按位置哈希确定
  const poolOf = (t: Plant) =>
    t.pine
      ? BROAD_COUNT + Math.floor(hash01(t.z + 0.37, t.x) * (POOL_SIZE - BROAD_COUNT))
      : Math.floor(hash01(t.x, t.z + 0.61) * BROAD_COUNT);

  // 程序化草丛：撒点不变，但只保留路边（8 米内）和远处（30 米外）的部分，中间由库的草叶块替代
  const tufts: Plant[] = [];
  for (let i = 0; i < 16000; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    if (nearPathReject(distanceToPath(x, z, path), 3.6, rand)) continue;
    if (reserved(x, z)) continue;
    const tint = 0.8 + rand() * 0.4;
    const d = distanceToPath(x, z, path);
    if (d >= GRASS_CLEAR && d < GRASS_DIST) continue;
    tufts.push({ x, z, s: 0.6 + rand() * 0.8, rot: rand() * Math.PI * 2, tint, variant: 0 });
  }

  // 灌木（矮）与林下灌木（高）：撒点不变，渲染改用库的灌木
  const bushes: Plant[] = [];
  for (let i = 0; i < 900; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    const density = 0.5 + 0.5 * Math.cos(x * 0.03 - 0.7) * Math.sin(z * 0.02 + 0.3);
    if (rand() > density * 0.8) continue;
    if (nearPathReject(distanceToPath(x, z, path), 4.5, rand)) continue;
    if (reserved(x, z)) continue;
    bushes.push({ x, z, s: 0.7 + rand() * 0.6, rot: rand() * Math.PI * 2, tint: 0.85 + rand() * 0.3, variant: 0 });
  }

  const flowers: Plant[] = [];
  for (let i = 0; i < 1400; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    if (nearPathReject(distanceToPath(x, z, path), 3.2, rand)) continue;
    if (reserved(x, z)) continue;
    flowers.push({ x, z, s: 0.7 + rand() * 0.5, rot: 0, tint: 0.85 + rand() * 0.3, variant: 0 });
  }

  const litter: Plant[] = [];
  for (let i = 0; i < 2600; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    if (nearPathReject(distanceToPath(x, z, path), 3.4, rand)) continue;
    if (reserved(x, z)) continue;
    litter.push({ x, z, s: 0.6 + rand() * 0.8, rot: rand() * Math.PI * 2, tint: 0.75 + rand() * 0.5, variant: 0 });
  }

  // 林下灌木层：比普通灌木高大（1.5~3 米），只长在林地密集处，离路较远
  const shrubs: Plant[] = [];
  for (let i = 0; i < 2600; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    const density = 0.5 + 0.5 * Math.sin(x * 0.021 + 1.1) * Math.cos(z * 0.026 - 0.4);
    if (rand() > density * 0.7) continue;
    if (nearPathReject(distanceToPath(x, z, path), 6, rand)) continue;
    if (reserved(x, z)) continue;
    shrubs.push({ x, z, s: 1.4 + rand() * 1.2, rot: rand() * Math.PI * 2, tint: 0.8 + rand() * 0.35, variant: 0 });
  }

  // 倒木：横躺在林地里的老树干，数量不多
  const logs: Plant[] = [];
  for (let i = 0; i < 600; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    const density = 0.5 + 0.5 * Math.sin(x * 0.021 + 1.1) * Math.cos(z * 0.026 - 0.4);
    if (rand() > density * 0.5) continue;
    if (nearPathReject(distanceToPath(x, z, path), 6.5, rand)) continue;
    if (reserved(x, z)) continue;
    logs.push({ x, z, s: 0.8 + rand() * 0.6, rot: rand() * Math.PI * 2, tint: 0.9 + rand() * 0.2, variant: 0 });
  }

  const group = new THREE.Group();
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // 程序化草丛（路边和远处）
  const tuftMaterial = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, side: THREE.DoubleSide });
  applyWind(tuftMaterial, { height: 0.5, amp: 0.1, flutter: 0.12 });
  const tuftMesh = new THREE.InstancedMesh(grassTuftGeometry(), tuftMaterial, tufts.length);
  windAttr(tuftMesh, baseArray(tufts));
  tufts.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    tuftMesh.setMatrixAt(i, dummy.matrix);
  });
  tuftMesh.instanceMatrix.needsUpdate = true;
  group.add(tuftMesh);

  // 倒木：树皮材质
  const barkTex = makeNoiseTexture(31, 0.55, 0.95);
  barkTex.repeat.set(1, 2);
  const logMesh = new THREE.InstancedMesh(
    logGeometry(),
    new THREE.MeshStandardMaterial({ color: '#6b4b2e', roughness: 0.95, map: barkTex }),
    logs.length
  );
  logMesh.castShadow = true;
  logs.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    logMesh.setMatrixAt(i, dummy.matrix);
  });
  logMesh.instanceMatrix.needsUpdate = true;
  group.add(logMesh);

  // 野花：小球，贴在草丛上方
  const flowerMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 });
  applyWind(flowerMat, { height: 0.35, amp: 0.06, flutter: 0.04 });
  const flowerMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.07, 0), flowerMat, flowers.length);
  windAttr(flowerMesh, baseArray(flowers));
  flowers.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z) + 0.3, t.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    flowerMesh.setMatrixAt(i, dummy.matrix);
  });
  flowerMesh.instanceMatrix.needsUpdate = true;
  group.add(flowerMesh);

  // 落叶：贴地的小片
  const litterMesh = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(0.22, 0.14).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, side: THREE.DoubleSide }),
    litter.length
  );
  litter.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z) + 0.03, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    litterMesh.setMatrixAt(i, dummy.matrix);
  });
  litterMesh.instanceMatrix.needsUpdate = true;
  group.add(litterMesh);

  // ---- 树、灌木和草：每个季节一套，切换季节时只切换显示 ----

  // 草地的块：6 米见方，离路 8~30 米之间铺设（块中心算），路中心 14 米内为近景高密度
  const grassCells: GrassCell[] = [];
  const cellsPerSide = Math.ceil((2 * EXTENT) / GRASS_TILE);
  for (let i = 0; i < cellsPerSide; i++) {
    for (let j = 0; j < cellsPerSide; j++) {
      const x = -EXTENT + (i + 0.5) * GRASS_TILE;
      const z = -EXTENT + (j + 0.5) * GRASS_TILE;
      const d = distanceToPath(x, z, path);
      if (d < GRASS_CLEAR || d >= GRASS_DIST) continue;
      if (reserved(x, z)) continue;
      grassCells.push({
        x,
        z,
        y: terrainY(x, z),
        near: d < GRASS_NEAR,
        hash: hash01(x * 1.3 + 0.2, z),
        rot: hash01(z, x) * Math.PI * 2,
      });
    }
  }

  // 广告牌图集：远处的树。每行一个树种变体，每个季节烘焙一次
  const atlasTarget = createAtlasTarget();
  const atlasScene = new THREE.Scene();
  const atlasHemi = new THREE.HemisphereLight('#ffffff', '#ffffff', 1);
  const atlasSun = new THREE.DirectionalLight('#fff0cc', 3.0);
  atlasSun.position.copy(opts.sunOffset);
  atlasScene.add(atlasHemi, atlasSun);
  let atlasRows: THREE.Group[] = [];

  interface SeasonScenery {
    group: THREE.Group;
    trees: TreePool;
    shrubs: TreePool;
    grass: GrassField;
    rows: THREE.Group[];
  }
  const seasonScenery = new Map<Season, SeasonScenery>();
  let active: SeasonScenery | null = null;

  // 把一组植物按离路线的远近放进变体池：近处（22 米内）用完整网格，远处用低模
  interface Item { t: Plant; mul: number; d: number; k: number }
  function addPlants(g: THREE.Group, pool: TreePool, items: Item[]) {
    const n = pool.variants.length;
    const nearM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const nearT = Array.from({ length: n }, () => [] as number[]);
    const midM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const midT = Array.from({ length: n }, () => [] as number[]);
    for (const it of items) {
      const v = pool.variants[it.k];
      dummy.position.set(it.t.x, terrainY(it.t.x, it.t.z), it.t.z);
      dummy.rotation.set(0, it.t.rot, 0);
      dummy.scale.setScalar(it.t.s * it.mul * v.scale);
      dummy.updateMatrix();
      const m = dummy.matrix.clone();
      if (it.d < NEAR_DIST) {
        nearM[it.k].push(m);
        nearT[it.k].push(it.t.tint);
      } else {
        midM[it.k].push(m);
        midT[it.k].push(it.t.tint);
      }
    }
    pool.variants.forEach((v, k) => {
      g.add(instanceLevel(v.near, nearM[k], nearT[k]));
      g.add(instanceLevel(v.mid, midM[k], midT[k]));
    });
  }

  // 生成一个季节的树、灌木和草
  function buildSeason(season: Season): SeasonScenery {
    const g = new THREE.Group();

    // 树：按离路线的远近分成三档（近景/中景 3D 实例，远景广告牌）
    const pool = buildTreePool(season);
    const n = pool.variants.length;
    const nearM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const nearT = Array.from({ length: n }, () => [] as number[]);
    const midM = Array.from({ length: n }, () => [] as THREE.Matrix4[]);
    const midT = Array.from({ length: n }, () => [] as number[]);
    const far: BillboardTree[] = [];
    for (const t of trees) {
      const k = poolOf(t);
      const d = distanceToPath(t.x, t.z, path);
      const y = terrainY(t.x, t.z);
      if (d >= BILLBOARD_DIST) {
        far.push({ x: t.x, y, z: t.z, s: t.s, sy: t.s, rot: t.rot, row: k, tint: t.tint });
        continue;
      }
      dummy.position.set(t.x, y, t.z);
      dummy.rotation.set(0, t.rot, 0);
      dummy.scale.setScalar(t.s * pool.variants[k].scale);
      dummy.updateMatrix();
      const m = dummy.matrix.clone();
      if (d < NEAR_DIST) {
        nearM[k].push(m);
        nearT[k].push(t.tint);
      } else {
        midM[k].push(m);
        midT[k].push(t.tint);
      }
    }
    pool.variants.forEach((v, k) => {
      g.add(instanceLevel(v.near, nearM[k], nearT[k]));
      g.add(instanceLevel(v.mid, midM[k], midT[k]));
    });
    g.add(createBillboards(far, atlasTarget.texture));

    // 灌木：矮灌木（系数 1）和林下灌木（系数 1.3，约 2 米高）都用库的灌木变体
    const shrubPool = buildShrubPool(season);
    const shrubKinds = SHRUB_POOL.length;
    const kindOf = (t: Plant) => Math.floor(hash01(t.x + 0.7, t.z - 0.3) * shrubKinds);
    const shrubItems: Item[] = [
      ...bushes.map(t => ({ t, mul: 1, d: distanceToPath(t.x, t.z, path), k: kindOf(t) })),
      ...shrubs.map(t => ({ t, mul: 1.3, d: distanceToPath(t.x, t.z, path), k: kindOf(t) })),
    ];
    addPlants(g, shrubPool, shrubItems);

    // 草：库的草叶块，每个季节不同（秋季枯黄，冬季发灰）
    const grass = createGrassField(season, grassCells);
    g.add(grass.group);

    return { group: g, trees: pool, shrubs: shrubPool, grass, rows: pool.variants.map(atlasRow) };
  }

  // 按季节烘焙图集：灯光和环境与当前季节一致，烘焙的树与 3D 树是同一套变体
  function bakeAtlas(s: SeasonScenery, season: Season) {
    const palette = SEASONS[season];
    atlasHemi.color.set(palette.hemiSky);
    atlasHemi.groundColor.set(palette.hemiGround);
    atlasHemi.intensity = palette.hemiIntensity;
    atlasScene.environment = opts.scene.environment;
    for (const r of atlasRows) atlasScene.remove(r);
    atlasRows = s.rows;
    atlasScene.add(...s.rows);
    renderAtlas(opts.renderer, atlasTarget, atlasScene, s.rows);
  }

  function setSeason(season: Season) {
    const palette = SEASONS[season];
    const tuftBase = new THREE.Color(palette.tuft);
    const flowerBase = new THREE.Color(palette.flower);
    const litterBase = new THREE.Color(palette.litter);
    tufts.forEach((t, i) => tuftMesh.setColorAt(i, color.copy(tuftBase).multiplyScalar(t.tint)));
    flowers.forEach((t, i) => flowerMesh.setColorAt(i, color.copy(flowerBase).multiplyScalar(t.tint)));
    litter.forEach((t, i) => litterMesh.setColorAt(i, color.copy(litterBase).multiplyScalar(t.tint)));
    for (const m of [tuftMesh, flowerMesh, litterMesh]) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }

    let s = seasonScenery.get(season);
    if (!s) {
      s = buildSeason(season);
      seasonScenery.set(season, s);
      group.add(s.group);
    }
    for (const [k, v] of seasonScenery) v.group.visible = k === season;
    active = s;
    bakeAtlas(s, season);
  }
  setSeason('normal');

  // 树的位置（供小地图画出林地）：位置、大小、是否针叶，以及小地图用的颜色类别（0~2）
  const woods = trees.map(t => ({ x: t.x, z: t.z, s: t.s, pine: t.pine === true, variant: poolOf(t) % 3 }));
  // 每帧调用，驱动草丛、树、灌木和库的草叶随风摆动
  function setTime(t: number) {
    setWindTime(t);
    if (active) {
      active.trees.setWind(t);
      active.shrubs.setWind(t);
      active.grass.setWind(t);
    }
  }

  return { group, setSeason, setTime, woods };
}
