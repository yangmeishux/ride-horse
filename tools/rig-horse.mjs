// 为 Grab3D 马模型添加骨骼与蒙皮权重（无骨骼网格 -> 可被步态代码驱动的 SkinnedMesh）。
// 骨骼名沿用原 Kiln 马的命名（Joint_Leg_*_Upper、Joint_Head、Joint_Neck、Joint_Tail），
// 因此 src/main.ts 中的步态代码无需改动；缰绳锚点 Anchor_Bit_L / R 挂在 Joint_Head 下。
//
// 使用步骤：
//   1. 下载 CC0 模型（见 public/models/LICENSE-horse.txt）为 horse.glb
//   2. 减面：gltf-transform simplify horse.glb horse-simple.glb --ratio 0.35 --error 0.002
//   3. 绑骨：node tools/rig-horse.mjs horse-simple.glb public/models/horse.glb
//
// 依赖（只需在本地安装，不写入 package.json）：
//   npm i --no-save @gltf-transform/core @gltf-transform/extensions
// 注意：ESM 不读取 NODE_PATH，请在能解析到上述依赖的目录（如 tools/ 下执行 npm i --no-save）里运行。

import { NodeIO, Accessor } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const [, , SRC, OUT] = process.argv;
if (!SRC || !OUT) {
  console.error('用法：node tools/rig-horse.mjs <输入.glb> <输出.glb>');
  process.exit(1);
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(SRC);
const root = doc.getRoot();
const scene = root.listScenes()[0];
const bodyNode = root.listNodes().find(n => n.getMesh());
if (!bodyNode) throw new Error('输入文件里没有网格');
const prim = bodyNode.getMesh().listPrimitives()[0];
const pos = prim.getAttribute('POSITION').getArray();
const count = pos.length / 3;
console.log('vertices', count);

bodyNode.setName('Horse_Body');
prim.getMaterial().setName('HorseCoat'); // 毛色切换依赖这个材质名

// ---------- 骨骼定义（绝对坐标，单位米；马头朝 +Z，前腿约 z=+0.3，后腿约 z=-0.9） ----------
// seg：骨骼覆盖的线段（折线），用于计算顶点到骨骼的距离
// fade：'upper' 随高度淡出（肩/髋以上不跟腿动）；'lower' 在躯干下缘淡出
const bones = [];
const addBone = (name, parent, pos, seg, sigma, fade = null) =>
  bones.push({ name, parent, pos, seg, sigma, fade });

addBone('Joint_Root', null, [0, 1.1, 0], [[[0, 1.0, -0.5], [0, 1.25, 0.25]]], 0.3);
addBone('Joint_Neck', 'Joint_Root', [0, 1.35, 0.3], [[[0, 1.35, 0.3], [0, 1.68, 0.9]]], 0.13);
addBone('Joint_Head', 'Joint_Neck', [0, 1.68, 0.9], [[[0, 1.68, 0.9], [0, 1.86, 1.2]]], 0.12);
addBone('Joint_Tail', 'Joint_Root', [0, 1.3, -1.0], [[[0, 1.3, -0.95], [0, 0.95, -1.15]]], 0.12);

for (const [side, sx] of [['FL', 1], ['FR', -1], ['BL', 1], ['BR', -1]]) {
  const hind = side.startsWith('B');
  const top = hind ? [sx * 0.17, 1.0, -0.55] : [sx * 0.15, 1.0, 0.35];
  const knee = hind ? [sx * 0.16, 0.6, -0.9] : [sx * 0.15, 0.5, 0.3];
  const lowerSeg = hind
    ? [knee, [sx * 0.16, 0.3, -0.97], [sx * 0.16, 0.03, -0.85]]
    : [knee, [sx * 0.16, 0.03, 0.27]];
  addBone(`Joint_Leg_${side}_Upper`, 'Joint_Root', top, [[top, knee]], 0.08, 'upper');
  addBone(`Joint_Leg_${side}_Lower`, `Joint_Leg_${side}_Upper`, knee, [lowerSeg], 0.08, 'lower');
}

// ---------- 逐顶点计算权重 ----------
const segDist = (p, a, b) => {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2));
  const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};
const polyDist = (p, polyline) => {
  let best = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) best = Math.min(best, segDist(p, polyline[i], polyline[i + 1]));
  return best;
};
const clamp01 = v => Math.max(0, Math.min(1, v));

const joints = new Uint16Array(count * 4);
const weights = new Float32Array(count * 4);
for (let v = 0; v < count; v++) {
  const p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const raw = bones.map(b => {
    let d = Infinity;
    for (const s of b.seg) d = Math.min(d, polyDist(p, s));
    let w = Math.exp(-0.5 * (d / b.sigma) ** 2);
    if (b.fade === 'upper') w *= clamp01((1.0 - p[1]) / 0.3);
    if (b.fade === 'lower') w *= clamp01((0.72 - p[1]) / 0.2);
    return w;
  });
  // 取权重最大的 4 根骨骼并归一化
  const order = raw.map((w, i) => [w, i]).sort((a, b) => b[0] - a[0]).slice(0, 4);
  const sum = order.reduce((s, [w]) => s + w, 0);
  if (sum < 1e-9) {
    joints.set([0, 0, 0, 0], v * 4);
    weights.set([1, 0, 0, 0], v * 4);
    continue;
  }
  for (let k = 0; k < 4; k++) {
    const [w, i] = order[k] ?? [0, 0];
    joints[v * 4 + k] = i;
    weights[v * 4 + k] = w / sum;
  }
}

// ---------- 创建骨骼节点与蒙皮 ----------
const jointNodes = new Map();
for (const b of bones) {
  const node = doc.createNode(b.name);
  const parentPos = b.parent ? bones.find(x => x.name === b.parent).pos : [0, 0, 0];
  node.setTranslation([b.pos[0] - parentPos[0], b.pos[1] - parentPos[1], b.pos[2] - parentPos[2]]);
  jointNodes.set(b.name, node);
}
for (const b of bones) {
  if (b.parent) jointNodes.get(b.parent).addChild(jointNodes.get(b.name));
}
const skeletonRoot = jointNodes.get('Joint_Root');
scene.addChild(skeletonRoot);

// 骨骼没有旋转，逆绑定矩阵只包含平移
const ibm = new Float32Array(bones.length * 16);
bones.forEach((b, i) => {
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -b.pos[0], -b.pos[1], -b.pos[2], 1], i * 16);
});
const skin = doc.createSkin('Horse_Skin').setSkeleton(skeletonRoot);
for (const b of bones) skin.addJoint(jointNodes.get(b.name));
skin.setInverseBindMatrices(doc.createAccessor('IBM').setType(Accessor.Type.MAT4).setArray(ibm));
bodyNode.setSkin(skin);

prim.setAttribute('JOINTS_0', doc.createAccessor('JOINTS_0').setType(Accessor.Type.VEC4).setArray(joints));
prim.setAttribute('WEIGHTS_0', doc.createAccessor('WEIGHTS_0').setType(Accessor.Type.VEC4).setArray(weights));

// ---------- 缰绳锚点：挂在头部骨骼下，跟随头部转动（嘴角约 (±0.075, 1.6, 1.08)） ----------
const head = jointNodes.get('Joint_Head');
const anchorL = doc.createNode('Anchor_Bit_L').setTranslation([0.075, 1.6 - 1.68, 1.08 - 0.9]);
const anchorR = doc.createNode('Anchor_Bit_R').setTranslation([-0.075, 1.6 - 1.68, 1.08 - 0.9]);
head.addChild(anchorL).addChild(anchorR);

await io.write(OUT, doc);
console.log('written', OUT, 'joints', bones.length);
