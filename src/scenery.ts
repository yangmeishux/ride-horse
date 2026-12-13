import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32 } from './rng';
import { terrainY } from './terrain';
import { SEASONS, Season, SeasonPalette } from './season';
import { makeNoiseTexture, makeLeafTexture } from './textures';
import { applyWind, setWindTime } from './wind';
import { CANOPY_LAYER } from './canopy-light';
import { BillboardTree, ROWS, createAtlasTarget, createBillboards, renderAtlas, setBillboardTints } from './billboard';

const EXTENT = 260; // 植被分布范围（米）

interface Plant { x: number; z: number; s: number; rot: number; tint: number; variant: number; pine?: boolean }

// 近景大树：位置、大小、朝向和使用的模型编号（0/1 对应 island_tree_01 / island_tree_02）
interface Hero { x: number; z: number; s: number; rot: number; model: number }

// 写实模型的基准缩放：原模型分别约 5 米和 3.4 米高，放大到接近程序化树的 10 米左右
const HERO_SCALE = [2.0, 2.8];

function distanceToPath(x: number, z: number, path: THREE.Vector2[]): number {
  let best = Infinity;
  for (const p of path) {
    const d = (p.x - x) ** 2 + (p.y - z) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// 路边的植被不用硬边界：距路中心 clear 米以内，越靠近路越不容易长出植被，
// 从完全没有渐变到正常长草，中间是概率过渡，边界看不出一条线。
function nearPathReject(d: number, clear: number, rand: () => number): boolean {
  if (d >= clear) return false;
  const t = Math.min(1, Math.max(0, (d / clear - 0.3) / 0.7));
  const keep = t * t * (3 - 2 * t); // smoothstep
  return rand() > keep;
}

// 位置哈希（0~1）：树种等确定性选择用，不消耗随机数，所以不影响原来的撒点序列
const hash01 = (x: number, z: number) => {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

// 让几何体的轮廓不规则：沿中心做确定性扰动（只依赖顶点位置，共享顶点的扰动一致）
function lumpy(geo: THREE.BufferGeometry, cx: number, cy: number, cz: number, amount: number): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = 1 + amount * Math.sin(x * 3.1 + y * 1.7) * Math.cos(z * 2.7 - y * 2.2) + amount * 0.45 * Math.sin(y * 5.3 + x * 4.1);
    pos.setXYZ(i, cx + (x - cx) * k, cy + (y - cy) * k, cz + (z - cz) * k);
  }
  geo.computeVertexNormals();
  return geo;
}

// 树冠中心高度（米）：树干约 6.8 米高，树冠在枝端展开
const CANOPY_Y = 7.5;

// 树干：锥形主干 + 六根从上部向外伸出的粗枝（合并成一个几何体，所有树共用）
function treeTrunkGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(555);
  const parts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.12, 0.3, 6.8, 9).translate(0, 3.4, 0)];
  const up = new THREE.Vector3(0, 1, 0);
  for (let b = 0; b < 6; b++) {
    const y = 3.8 + b * 0.5 + rand() * 0.3;
    const ang = b * 1.05 + rand() * 0.4;
    const len = 2.4 + rand() * 1.2;
    const dir = new THREE.Vector3(Math.cos(ang) * 0.8, 0.9 + rand() * 0.6, Math.sin(ang) * 0.8).normalize();
    const branch = new THREE.CylinderGeometry(0.06, 0.16, len, 6).translate(0, len / 2, 0);
    branch.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir));
    parts.push(branch.translate(0, y, 0));
  }
  return mergeGeometries(parts, false)!;
}

// 阔叶树冠：五团大小不同的球体散布在枝端，合并后扰动，轮廓不规则
function broadCanopyGeometry(): THREE.BufferGeometry {
  // 主冠压扁成椭球，再用随机分布的小冠团打散外轮廓，底部略收，更接近阔叶树
  const rand = mulberry32(2024);
  const parts: THREE.BufferGeometry[] = [
    new THREE.IcosahedronGeometry(2.0, 2).scale(1, 0.8, 1).translate(0, CANOPY_Y, 0),
  ];
  for (let i = 0; i < 9; i++) {
    const ang = rand() * Math.PI * 2;
    const dist = 1.0 + rand() * 1.1;
    const r = 0.8 + rand() * 0.6;
    const y = CANOPY_Y - 0.3 + rand() * 2.0;
    parts.push(
      new THREE.IcosahedronGeometry(r, 1)
        .scale(1, 0.85, 1)
        .translate(Math.cos(ang) * dist, y, Math.sin(ang) * dist)
    );
  }
  const cleaned = parts.map(g => {
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    return g;
  });
  const merged = mergeVertices(mergeGeometries(cleaned, false)!, 1e-3);
  return lumpy(merged, 0, CANOPY_Y, 0, 0.2);
}

// 针叶树冠：三层锥体叠起来，底层最宽，顶部收尖，总高约 10.5 米
function pineCanopyGeometry(): THREE.BufferGeometry {
  const parts = [
    new THREE.ConeGeometry(2.3, 5.0, 9, 2).translate(0, 3.6, 0),
    new THREE.ConeGeometry(1.7, 4.2, 9, 2).translate(0, 6.0, 0),
    new THREE.ConeGeometry(1.0, 3.4, 9, 2).translate(0, 8.0, 0),
  ].map(g => {
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    return g;
  });
  const merged = mergeVertices(mergeGeometries(parts, false)!, 1e-3);
  return lumpy(merged, 0, 6, 0, 0.05);
}

// 冬季光秃的树冠：从树干上部伸出 7 根粗枝，每根枝上再分出细枝，合并成一个几何体（占据的空间与阔叶树冠相近）
function bareCrownGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(4711);
  const parts: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  // 一根圆柱：从 a 到 b，a 端半径 r0，b 端半径 r1
  const stick = (a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number) => {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const g = new THREE.CylinderGeometry(r1, r0, len, 5).translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()));
    parts.push(g.translate(a.x, a.y, a.z));
  };
  for (let b = 0; b < 7; b++) {
    const ang = b * 0.9 + rand() * 0.4;
    const root = new THREE.Vector3(0, 5.6 + rand() * 1.2, 0);
    const len = 3.0 + rand() * 1.6;
    const dir = new THREE.Vector3(Math.cos(ang), 0.7 + rand() * 0.5, Math.sin(ang)).normalize();
    stick(root, root.clone().addScaledVector(dir, len), 0.1, 0.22);
    // 每根粗枝上分出 4 根细枝，朝两侧和上方伸展
    for (let s = 0; s < 4; s++) {
      const from = root.clone().addScaledVector(dir, len * (0.35 + 0.2 * s + rand() * 0.1));
      const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(rand() < 0.5 ? -1 : 1);
      const twig = dir.clone().multiplyScalar(0.5).addScaledVector(side, 0.8).add(new THREE.Vector3(0, 0.5 + rand() * 0.4, 0)).normalize();
      stick(from, from.clone().addScaledVector(twig, 1.2 + rand() * 1.2), 0.03, 0.05);
    }
    // 梢端的小枝
    const tip = root.clone().addScaledVector(dir, len);
    for (let s = 0; s < 3; s++) {
      const twig = new THREE.Vector3((rand() - 0.5) * 0.8, 0.6 + rand() * 0.5, (rand() - 0.5) * 0.8).normalize();
      stick(tip, tip.clone().addScaledVector(twig, 0.8 + rand() * 0.6), 0.02, 0.035);
    }
  }
  // 树干上部的中心细枝，让树冠中间也有枝条
  for (let s = 0; s < 6; s++) {
    const ang = rand() * Math.PI * 2;
    const from = new THREE.Vector3(0, 5.0 + rand() * 2.5, 0);
    const twig = new THREE.Vector3(Math.cos(ang), 0.6 + rand() * 0.7, Math.sin(ang)).normalize();
    stick(from, from.clone().addScaledVector(twig, 2.2 + rand() * 1.5), 0.04, 0.07);
  }
  const cleaned = parts.map(g => {
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    return g;
  });
  const merged = mergeGeometries(cleaned, false)!;
  merged.computeVertexNormals();
  return merged;
}

// 灌木：几团低矮的球体
function bushGeometry(): THREE.BufferGeometry {
  const parts = [
    new THREE.IcosahedronGeometry(0.55, 1).translate(0, 0.5, 0),
    new THREE.IcosahedronGeometry(0.4, 1).translate(0.45, 0.4, 0.2),
    new THREE.IcosahedronGeometry(0.42, 1).translate(-0.35, 0.38, -0.3),
  ].map(g => {
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    return g;
  });
  const merged = mergeVertices(mergeGeometries(parts, false)!, 1e-3);
  return lumpy(merged, 0, 0.5, 0, 0.18);
}

// 林下灌木：五团大小不同的球体叠成高丛，比普通灌木高很多
function shrubGeometry(): THREE.BufferGeometry {
  const parts = [
    new THREE.IcosahedronGeometry(0.9, 1).translate(0, 1.0, 0),
    new THREE.IcosahedronGeometry(0.7, 1).translate(0.6, 1.5, 0.3),
    new THREE.IcosahedronGeometry(0.65, 1).translate(-0.5, 1.35, -0.4),
    new THREE.IcosahedronGeometry(0.55, 1).translate(0.2, 0.6, -0.7),
    new THREE.IcosahedronGeometry(0.5, 1).translate(-0.4, 0.5, 0.6),
  ].map(g => {
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    return g;
  });
  const merged = mergeVertices(mergeGeometries(parts, false)!, 1e-3);
  return lumpy(merged, 0, 1.0, 0, 0.2);
}

// 倒木：横放的圆柱（沿 X 方向），中心在地面以上一点
function logGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.28, 0.3, 4, 8)
    .rotateZ(Math.PI / 2)
    .translate(0, 0.28, 0);
}

// 草簇：5 片斜向生长的草叶组成一簇，比锥体更像草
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

// 阔叶树的叶子局部矩阵（与 createScenery 里叶子的生成方式相同）。
// 广告牌烘焙时用它摆出一棵标准树的叶子，所以烘焙结果与 3D 树的叶子布局一致。
function broadLeafLocal(seed: number, count = 110): THREE.Matrix4[] {
  const r = mulberry32(seed);
  const out: THREE.Matrix4[] = [];
  for (let k = 0; k < count; k++) {
    const u = r() * 2 - 1;
    const phi = r() * Math.PI * 2;
    const sr = Math.sqrt(1 - u * u);
    const rad = 0.75 + 0.4 * r();
    const pos = new THREE.Vector3(sr * Math.cos(phi) * 2.8 * rad, CANOPY_Y + u * 2.2 * rad, sr * Math.sin(phi) * 2.8 * rad);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * Math.PI * 2, r() * Math.PI * 2, r() * Math.PI * 2));
    const scale = 0.65 + 0.7 * r();
    out.push(new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(scale, scale, scale)));
  }
  return out;
}

// 离路线超过这个距离的树改用广告牌（烘焙的图片），近处保留 3D 模型
const BILLBOARD_DIST = 60;

// 林地（树 + 草 + 灌木 + 野花 + 落叶）。用固定种子撒点：密度由低频函数控制，形成疏密不一的林地和空地。
// reserved：湖和厩舎等地标占用的区域，里面不种树和草。
// 返回的 setSeason 只改实例颜色，不会重新撒点。
export function createScenery(
  path: THREE.Vector2[],
  reserved: (x: number, z: number) => boolean,
  opts: { renderer: THREE.WebGLRenderer; sunOffset: THREE.Vector3 }
) {
  const rand = mulberry32(20261212);

  const allTrees: Plant[] = [];
  for (let i = 0; i < 2900; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    const density = 0.5 + 0.5 * Math.sin(x * 0.021 + 1.1) * Math.cos(z * 0.026 - 0.4);
    if (rand() > density * 0.9 + 0.1) continue;
    if (nearPathReject(distanceToPath(x, z, path), 10, rand)) continue; // 树离路远一点，过渡是渐变的
    if (reserved(x, z)) continue;
    const tint = 0.85 + rand() * 0.3;
    // 变体由色调推出（不额外消耗随机数），让树冠颜色有三种深浅
    const variant = Math.min(2, Math.floor(((tint - 0.85) / 0.3) * 3));
    allTrees.push({ x, z, s: 0.8 + rand() * 0.7, rot: rand() * Math.PI * 2, tint, variant, pine: hash01(x, z) < 0.3 });
  }

  // 近景大树：路边 9~40 米内挑约 50 棵阔叶树，改用 Poly Haven 写实模型渲染（每隔 4 棵取一棵，两种模型交替）；
  // 这些树不再用程序化树重复生成，其余树仍用程序化树。
  const heroes: Hero[] = [];
  const heroIds = new Set<Plant>();
  let picked = 0;
  for (const t of allTrees) {
    if (t.pine) continue;
    const d = distanceToPath(t.x, t.z, path);
    if (d < 9 || d > 40) continue;
    if (picked++ % 4 !== 0) continue;
    heroes.push({ x: t.x, z: t.z, s: t.s, rot: t.rot, model: heroes.length % 2 });
    heroIds.add(t);
    if (heroes.length >= 50) break;
  }
  const trees = allTrees.filter(t => !heroIds.has(t));
  // 3D 树：离路线 60 米以内；更远的树（trees 里剩下的）改用广告牌
  const near3d = (t: Plant) => distanceToPath(t.x, t.z, path) < BILLBOARD_DIST;
  const trees3d = trees.filter(near3d);
  const farTrees = trees.filter(t => !near3d(t));

  const tufts: Plant[] = [];
  for (let i = 0; i < 16000; i++) {
    const x = (rand() * 2 - 1) * EXTENT;
    const z = (rand() * 2 - 1) * EXTENT;
    if (nearPathReject(distanceToPath(x, z, path), 3.6, rand)) continue;
    if (reserved(x, z)) continue;
    const tint = 0.8 + rand() * 0.4;
    tufts.push({ x, z, s: 0.6 + rand() * 0.8, rot: rand() * Math.PI * 2, tint, variant: 0 });
  }

  // 以下是新增的植被：放在原有撒点之后，不影响前面的树和草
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
  const broadTrees = trees3d.filter(t => !t.pine);
  const pineTrees = trees3d.filter(t => t.pine);

  // 树干：锥形，树皮用噪声纹理
  const barkTex = makeNoiseTexture(31, 0.55, 0.95);
  barkTex.repeat.set(1, 2);
  const trunkGeo = treeTrunkGeometry();
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#5c4129', roughness: 0.95, map: barkTex });
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees3d.length);
  trunks.castShadow = true;
  windAttr(trunks, baseArray(trees));
  applyWind(trunkMat, { height: 7, amp: 0.1, flutter: 0.02 });

  const broadMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0 });
  const pineMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0 });
  const broadCanopies = new THREE.InstancedMesh(broadCanopyGeometry(), broadMat, broadTrees.length);
  const pineCanopies = new THREE.InstancedMesh(pineCanopyGeometry(), pineMat, pineTrees.length);
  broadCanopies.castShadow = pineCanopies.castShadow = true;
  windAttr(broadCanopies, baseArray(broadTrees));
  windAttr(pineCanopies, baseArray(pineTrees));
  broadCanopies.layers.enable(CANOPY_LAYER);
  pineCanopies.layers.enable(CANOPY_LAYER);
  applyWind(broadMat, { height: 7.5, amp: 0.32, flutter: 0.05 });
  applyWind(pineMat, { height: 9, amp: 0.22, flutter: 0.03 });

  trees3d.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s, t.s * (0.9 + 0.2 * t.tint), t.s);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
  });
  // 叶片层：阔叶树冠外壳上的实例化叶片卡片，让树冠有层次和透光感
  // 每棵阔叶树 110 片叶：叶片多、大小错落，树冠边缘碎，叶片投下的影子也更斑驳（林下的光斑）
  const LEAVES = 110;
  const leafMat = new THREE.MeshStandardMaterial({
    map: makeLeafTexture(),
    alphaTest: 0.45,
    side: THREE.DoubleSide,
    roughness: 0.7,
    metalness: 0
  });
  const leafMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.42, 0.26), leafMat, broadTrees.length * LEAVES);
  leafMesh.castShadow = true;
  leafMesh.layers.enable(CANOPY_LAYER);
  // 每片叶子的根部就是它所在树的根部，所以整棵树的叶子跟着树一起摆，并带一点颤动
  windAttr(leafMesh, baseArray(broadTrees, LEAVES));
  applyWind(leafMat, { height: 7.5, amp: 0.32, flutter: 0.08 });
  const treeM = new THREE.Matrix4(), leafLocal = new THREE.Matrix4(), leafWorld = new THREE.Matrix4();
  const lpos = new THREE.Vector3(), lscale = new THREE.Vector3(), lquat = new THREE.Quaternion();
  const leafEuler = new THREE.Euler();

  broadTrees.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s, t.s * (0.9 + 0.2 * t.tint), t.s);
    dummy.updateMatrix();
    broadCanopies.setMatrixAt(i, dummy.matrix);
    treeM.copy(dummy.matrix);

    // 每棵树用自己的随机序列（只依赖序号），叶子散布在树冠外壳上
    const r = mulberry32(1000 + i * 13);
    for (let k = 0; k < LEAVES; k++) {
      const u = r() * 2 - 1; // 纬度方向
      const phi = r() * Math.PI * 2;
      const sr = Math.sqrt(1 - u * u);
      const rad = 0.75 + 0.4 * r();
      lpos.set(sr * Math.cos(phi) * 2.8 * rad, CANOPY_Y + u * 2.2 * rad, sr * Math.sin(phi) * 2.8 * rad);
      leafEuler.set(r() * Math.PI * 2, r() * Math.PI * 2, r() * Math.PI * 2);
      lquat.setFromEuler(leafEuler);
      lscale.setScalar(0.65 + 0.7 * r());
      leafLocal.compose(lpos, lquat, lscale);
      leafWorld.multiplyMatrices(treeM, leafLocal);
      leafMesh.setMatrixAt(i * LEAVES + k, leafWorld);
    }
  });
  leafMesh.instanceMatrix.needsUpdate = true;
  group.add(leafMesh);
  pineTrees.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s * 0.9, t.s * (1.0 + 0.2 * t.tint), t.s * 0.9);
    dummy.updateMatrix();
    pineCanopies.setMatrixAt(i, dummy.matrix);
  });
  trunks.instanceMatrix.needsUpdate = true;
  broadCanopies.instanceMatrix.needsUpdate = true;
  pineCanopies.instanceMatrix.needsUpdate = true;
  group.add(trunks, broadCanopies, pineCanopies);

  // 冬季的光秃树枝：与阔叶树冠共用实例矩阵和风场，只在冬季显示（冬季隐藏树冠和叶子）
  const twigMat = new THREE.MeshStandardMaterial({ color: '#4b3d30', roughness: 1, metalness: 0 });
  applyWind(twigMat, { height: 7.5, amp: 0.32, flutter: 0.03 });
  const twigs = new THREE.InstancedMesh(bareCrownGeometry(), twigMat, broadTrees.length);
  twigs.instanceMatrix.array.set(broadCanopies.instanceMatrix.array);
  twigs.instanceMatrix.needsUpdate = true;
  twigs.castShadow = true;
  windAttr(twigs, baseArray(broadTrees));
  twigs.visible = false;
  group.add(twigs);

  // 草丛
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

  // 灌木
  const bushMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 });
  applyWind(bushMat, { height: 1.1, amp: 0.1, flutter: 0.05 });
  const bushMesh = new THREE.InstancedMesh(bushGeometry(), bushMat, bushes.length);
  bushMesh.castShadow = true;
  windAttr(bushMesh, baseArray(bushes));
  bushes.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    bushMesh.setMatrixAt(i, dummy.matrix);
  });
  bushMesh.instanceMatrix.needsUpdate = true;
  group.add(bushMesh);

  // 林下灌木层
  const shrubMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 });
  applyWind(shrubMat, { height: 2.2, amp: 0.16, flutter: 0.05 });
  const shrubMesh = new THREE.InstancedMesh(shrubGeometry(), shrubMat, shrubs.length);
  shrubMesh.castShadow = true;
  windAttr(shrubMesh, baseArray(shrubs));
  shrubs.forEach((t, i) => {
    dummy.position.set(t.x, terrainY(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s, t.s * (0.9 + 0.2 * t.tint), t.s);
    dummy.updateMatrix();
    shrubMesh.setMatrixAt(i, dummy.matrix);
  });
  shrubMesh.instanceMatrix.needsUpdate = true;
  group.add(shrubMesh);

  // 倒木：树皮材质，与树干共用纹理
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

  // 大树的季节颜色：Poly Haven 模型自带叶子材质，只能用颜色乘法近似（秋季偏橙，冬季偏灰褐）
  const HERO_TINT: Record<Season, string> = { normal: '#ffffff', autumn: '#e0a46a', winter: '#7d7568' };
  const heroMaterials: THREE.MeshStandardMaterial[] = [];

  // 冬季的光秃树枝（广告牌图集里的树枝，与 3D 树枝相同）
  const atlasTwigGeo = bareCrownGeometry();
  const atlasTwigMat = new THREE.MeshStandardMaterial({ color: '#4b3d30', roughness: 1, metalness: 0 });

  // 广告牌图集：远处的树。每行一种树（阔叶三种变体 + 针叶），每季节用同一套树模型重新烘焙，颜色与 3D 树一致
  const atlasTarget = createAtlasTarget();
  const atlasScene = new THREE.Scene();
  const atlasHemi = new THREE.HemisphereLight('#ffffff', '#ffffff', 1);
  const atlasSun = new THREE.DirectionalLight('#fff0cc', 3.0);
  atlasSun.position.copy(opts.sunOffset);
  atlasScene.add(atlasHemi, atlasSun);

  const atlasLeafLocal = broadLeafLocal(1000); // 与场景中第 0 棵树的叶子布局相同
  const atlasTrunkMat = new THREE.MeshStandardMaterial({ color: '#5c4129', roughness: 0.95, map: barkTex });
  const atlasLeafMat = new THREE.MeshStandardMaterial({ map: makeLeafTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.7, metalness: 0 });
  const atlasTrunkGeo = treeTrunkGeometry();
  const atlasBroadGeo = broadCanopyGeometry();
  const atlasPineGeo = pineCanopyGeometry();
  const atlasRows: THREE.Object3D[] = [];
  const atlasCanopyMats: THREE.MeshStandardMaterial[] = [];
  const atlasCanopies: THREE.Mesh[] = []; // 阔叶树冠（冬季隐藏）
  const atlasLeaves: THREE.InstancedMesh[] = []; // 阔叶三行的叶子（颜色按季节变）
  const atlasTwigs: THREE.Mesh[] = []; // 阔叶三行的光秃树枝（只在冬季显示）
  for (let r = 0; r < ROWS; r++) {
    const row = new THREE.Group();
    row.add(new THREE.Mesh(atlasTrunkGeo, atlasTrunkMat));
    if (r < 3) {
      const canopyMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0 });
      atlasCanopyMats.push(canopyMat);
      const canopy = new THREE.Mesh(atlasBroadGeo, canopyMat);
      atlasCanopies.push(canopy);
      row.add(canopy);
      const leaves = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.42, 0.26), atlasLeafMat, LEAVES);
      atlasLeafLocal.forEach((m, k) => leaves.setMatrixAt(k, m));
      leaves.instanceMatrix.needsUpdate = true;
      row.add(leaves);
      atlasLeaves.push(leaves);
      const twig = new THREE.Mesh(atlasTwigGeo, atlasTwigMat);
      twig.visible = false;
      atlasTwigs.push(twig);
      row.add(twig);
    } else {
      atlasCanopyMats.push(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0 }));
      row.add(new THREE.Mesh(atlasPineGeo, atlasCanopyMats[r]));
    }
    atlasRows.push(row);
    atlasScene.add(row);
  }

  // 远景广告牌：位置、朝向和行号直接来自 farTrees（与 3D 树的缩放一致）
  const billboardTrees: BillboardTree[] = farTrees.map(t => ({
    x: t.x,
    y: terrainY(t.x, t.z),
    z: t.z,
    s: t.s,
    sy: t.s * (0.9 + 0.2 * t.tint),
    rot: t.rot,
    row: t.pine ? 3 : t.variant,
    tint: t.tint,
  }));
  const billboardMesh = createBillboards(billboardTrees, atlasTarget.texture);
  group.add(billboardMesh);

  const tmpLeafColor = new THREE.Color();
  // 按季节烘焙图集：灯光、树冠颜色、叶子颜色和冬季树枝都与当前季节的 3D 树一致
  function bakeAtlas(palette: SeasonPalette, season: Season) {
    atlasHemi.color.set(palette.hemiSky);
    atlasHemi.groundColor.set(palette.hemiGround);
    atlasHemi.intensity = palette.hemiIntensity;
    const winter = season === 'winter';
    for (let r = 0; r < 3; r++) {
      const canopy = new THREE.Color(palette.canopy[r]);
      atlasCanopyMats[r].color.copy(canopy).multiplyScalar(0.6); // 树冠核心比叶子暗（与 3D 树一致）
      atlasCanopies[r].visible = !winter;
      atlasLeaves[r].visible = !winter;
      atlasTwigs[r].visible = winter;
      for (let k = 0; k < LEAVES; k++) {
        const shade = 0.82 + 0.36 * hash01(0.5, k + 0.25);
        atlasLeaves[r].setColorAt(k, tmpLeafColor.copy(canopy).multiplyScalar(shade));
      }
      atlasLeaves[r].instanceColor!.needsUpdate = true;
    }
    atlasCanopyMats[3].color.set(palette.pine);
    renderAtlas(opts.renderer, atlasTarget, atlasScene, atlasRows);
  }

  function setSeason(season: Season) {
    const palette = SEASONS[season];
    const canopyBase = palette.canopy.map(c => new THREE.Color(c));
    const tuftBase = new THREE.Color(palette.tuft);
    const pineBase = new THREE.Color(palette.pine);
    const bushBase = new THREE.Color(palette.bush);
    const flowerBase = new THREE.Color(palette.flower);
    const litterBase = new THREE.Color(palette.litter);
    // 树冠颜色：秋季每棵树的转色程度不同（35%~100%，没转色的树保持绿色），叶子在两种相邻颜色之间混合
    const greenBase = SEASONS.normal.canopy.map(c => new THREE.Color(c));
    const mixed = new THREE.Color();
    broadTrees.forEach((t, i) => {
      const amt = season === 'autumn' ? 0.35 + 0.65 * hash01(t.x, t.z) : 1;
      // 树冠核心：比叶子暗，透过叶缝时显得更有深度
      const treeCol = color.copy(greenBase[t.variant]).lerp(canopyBase[t.variant], amt);
      broadCanopies.setColorAt(i, treeCol.clone().multiplyScalar(t.tint * 0.6));
      for (let k = 0; k < LEAVES; k++) {
        const h = hash01(i + 0.5, k + 0.25);
        const shade = 0.82 + 0.36 * h;
        mixed.copy(canopyBase[t.variant]).lerp(canopyBase[(t.variant + 1) % 3], 0.5 * h);
        leafMesh.setColorAt(i * LEAVES + k, color.copy(greenBase[t.variant]).lerp(mixed, amt).multiplyScalar(t.tint * shade));
      }
    });
    pineTrees.forEach((t, i) => {
      pineCanopies.setColorAt(i, color.copy(pineBase).multiplyScalar(t.tint));
    });
    tufts.forEach((t, i) => tuftMesh.setColorAt(i, color.copy(tuftBase).multiplyScalar(t.tint)));
    bushes.forEach((t, i) => bushMesh.setColorAt(i, color.copy(bushBase).multiplyScalar(t.tint)));
    // 林下灌木比普通灌木稍暗，树荫下的感觉
    shrubs.forEach((t, i) => shrubMesh.setColorAt(i, color.copy(bushBase).multiplyScalar(t.tint * 0.85)));
    flowers.forEach((t, i) => flowerMesh.setColorAt(i, color.copy(flowerBase).multiplyScalar(t.tint)));
    litter.forEach((t, i) => litterMesh.setColorAt(i, color.copy(litterBase).multiplyScalar(t.tint)));
    for (const m of [broadCanopies, pineCanopies, tuftMesh, bushMesh, shrubMesh, flowerMesh, litterMesh, leafMesh]) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    // 冬季：阔叶树冠和叶子隐藏，显示光秃的树枝
    const winter = season === 'winter';
    broadCanopies.visible = leafMesh.visible = !winter;
    twigs.visible = winter;
    // 写实大树（Poly Haven）：颜色乘法近似季节变化
    for (const m of heroMaterials) m.color.set(HERO_TINT[season]);
    // 远景广告牌：图集里的颜色是整季统一的，这里按每棵树的转色程度修正（靠实例颜色乘数）
    const billTints = new Float32Array(farTrees.length * 3);
    farTrees.forEach((t, j) => {
      const amt = season === 'autumn' ? 0.35 + 0.65 * hash01(t.x, t.z) : 1;
      const g = greenBase[t.variant], a = canopyBase[t.variant];
      const ratio = [g.r / a.r, g.g / a.g, g.b / a.b];
      for (let c = 0; c < 3; c++) {
        const f = t.pine ? 1 : ratio[c] * (1 - amt) + amt;
        billTints[j * 3 + c] = f * t.tint;
      }
    });
    setBillboardTints(billboardMesh, billTints);
    bakeAtlas(palette, season);
  }
  setSeason('normal');

  // 树的位置（供小地图画出林地）
  // 给地图用：位置、树大小和是否针叶，地图上按这些画出树冠
  const woods = allTrees.map(t => ({ x: t.x, z: t.z, s: t.s, pine: t.pine === true, variant: t.variant }));
  // 每帧调用，驱动草丛摆动
  function setTime(t: number) {
    setWindTime(t);
  }
  // 把 Poly Haven 模型放到对应的近景树位置：模型每个网格用一个 InstancedMesh，保留原材质和贴图
  const dummyHero = new THREE.Object3D();
  const heroTree = new THREE.Matrix4(), heroWorld = new THREE.Matrix4();
  function setHeroModel(model: number, gltfScene: THREE.Object3D) {
    const spots = heroes.filter(h => h.model === model);
    if (spots.length === 0) return;
    gltfScene.updateMatrixWorld(true);
    gltfScene.traverse(o => {
      if (!(o as THREE.Mesh).isMesh) return;
      const mesh = o as THREE.Mesh;
      const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, spots.length);
      // 写实大树同样参与风场：根部固定在地面上，树冠随风摆动
      windAttr(inst, baseArray(spots));
      inst.layers.enable(CANOPY_LAYER);
      applyWind(mesh.material as THREE.Material, { height: 9, amp: 0.3, flutter: 0.04 });
      heroMaterials.push(mesh.material as THREE.MeshStandardMaterial);
      spots.forEach((h, i) => {
        dummyHero.position.set(h.x, terrainY(h.x, h.z), h.z);
        dummyHero.rotation.set(0, h.rot, 0);
        dummyHero.scale.setScalar(h.s * HERO_SCALE[model]);
        dummyHero.updateMatrix();
        heroTree.copy(dummyHero.matrix);
        heroWorld.multiplyMatrices(heroTree, mesh.matrixWorld);
        inst.setMatrixAt(i, heroWorld);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = true;
      inst.receiveShadow = true;
      group.add(inst);
    });
  }

  return { group, setSeason, setTime, woods, setHeroModel };
}
