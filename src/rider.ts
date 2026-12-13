import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

// 骑手视角：双手（写实手模型，CC0）、袖子和缰绳。
// 双手挂在相机下面（相机坐标系），位置随视野宽高比调整，停在屏幕下缘。
// 缰绳从马嘴两侧的锚点（Anchor_Bit_L / R，挂在马头骨骼下）连到拳心，每帧按锚点的实际位置更新。

const UP = new THREE.Vector3(0, 1, 0);
const REIN_SEGMENTS = 20; // 缰绳的分段数（每段是带状网格的一个截面）
const REIN_WIDTH = 0.013; // 缰绳（皮带）宽度，米
const REIN_SAG = 0.06; // 缰绳中点下垂量（米）
const HAND_DISTANCE = 0.62; // 手到眼睛的距离（米）
const HAND_LENGTH = 0.19; // 手腕到中指指尖约 19 厘米
// 拳心的默认位置（手的局部坐标），模型未加载时缰绳连到这里
const GRIP = new THREE.Vector3(0, 0.02, -0.03);

// 模型坐标 → 手的局部坐标：手指朝上（+Y），手背朝向镜头（+Z），拇指朝 +X
// 模型中手指沿 -Z 伸出、手背朝 +Y、拇指在 +X 侧
const HAND_ROT = new THREE.Matrix4().set(
  1, 0, 0, 0,
  0, 0, -1, 0,
  0, 1, 0, 0,
  0, 0, 0, 1
);
const HAND_Q = new THREE.Quaternion().setFromRotationMatrix(HAND_ROT);

// 每根手指三个关节的屈曲角（弧度）：负值为卷向掌心
const FLEX: Record<string, number[]> = {
  index: [-1.5, -1.6, -0.9],
  middle: [-1.6, -1.7, -1.0],
  ring: [-1.5, -1.6, -0.95],
  pinky: [-1.4, -1.5, -0.9],
  thumb: [-0.5, -0.9, -0.6], // 拇指压在指节上方
};
const FLEX_AXIS = new THREE.Vector3(0, 0, 1); // 屈指轴是各关节的局部 Z

const sleeveMat = new THREE.MeshStandardMaterial({ color: '#2d3530', roughness: 0.85 });
const leatherMat = new THREE.MeshStandardMaterial({ color: '#4a2e1a', roughness: 0.45, side: THREE.DoubleSide });

// 缰绳网格：左右两列顶点，每帧更新位置和法线
type Ribbon = { pos: THREE.BufferAttribute; nor: THREE.BufferAttribute };

// 沿 from→to 方向放置一段圆柱（底部半径 r0，顶部半径 r1）
function limb(from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number, mat: THREE.Material): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = dir.length();
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, len, 14), mat);
  mesh.position.copy(from).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
  mesh.castShadow = true;
  return mesh;
}

// 手的骨架：袖子（前臂）和袖口。手本身由模型提供。
function buildSleeve(side: -1 | 1): THREE.Group {
  const hand = new THREE.Group();
  const wrist = new THREE.Vector3(0, 0, 0);
  const elbow = new THREE.Vector3(side * 0.16, -0.62, 0.36);
  hand.add(limb(elbow, wrist, 0.036, 0.028, sleeveMat));
  // 袖口：朝向前臂方向，盖住手腕与手模型的接缝
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.028, 0.024, 14), sleeveMat);
  const toElbow = elbow.clone().sub(wrist).normalize();
  cuff.quaternion.setFromUnitVectors(UP, toElbow.clone().negate());
  cuff.position.copy(wrist).addScaledVector(toElbow, -0.012);
  hand.add(cuff);
  return hand;
}

// 把手模型整理成“手腕在原点、手指朝上、手背朝镜头”的局部坐标
function prepareHandTemplate(gltfScene: THREE.Object3D): THREE.Object3D {
  gltfScene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltfScene);
  const size = box.max.z - box.min.z; // 手长（沿模型 Z）
  const s = HAND_LENGTH / size;
  let wristBone: THREE.Object3D | undefined;
  gltfScene.traverse(o => {
    if (o.name === 'hand_r') wristBone = o;
  });
  const wrist = new THREE.Vector3();
  if (wristBone) wristBone.getWorldPosition(wrist);

  const container = new THREE.Group();
  container.add(gltfScene);
  container.quaternion.copy(HAND_Q);
  container.scale.setScalar(s);
  container.position.copy(wrist).applyQuaternion(HAND_Q).multiplyScalar(-s);
  return container;
}

// 摆出握拳姿势：四指三节逐节卷向掌心，拇指保持原状
function curlFingers(root: THREE.Object3D) {
  for (const finger of Object.keys(FLEX)) {
    FLEX[finger].forEach((angle, j) => {
      const bone = root.getObjectByName(`${finger}_0${j + 1}_r`);
      if (!bone) return;
      bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(FLEX_AXIS, angle));
    });
  }
}

// 拳心的位置：中指两节关节的中点（卷曲后取，缰绳连到这里）
function fistBones(root: THREE.Object3D): [THREE.Object3D, THREE.Object3D] | null {
  const a = root.getObjectByName('middle_01_r');
  const b = root.getObjectByName('middle_02_r');
  return a && b ? [a, b] : null;
}

export function createRider(camera: THREE.PerspectiveCamera) {
  const root = new THREE.Group();
  camera.add(root);

  const handL = buildSleeve(-1);
  const handR = buildSleeve(1);
  root.add(handL, handR);

  // 手模型（加载后挂在袖子下面）
  let template: THREE.Object3D | null = null;
  const fistL: { bones: [THREE.Object3D, THREE.Object3D] | null } = { bones: null };
  const fistR: { bones: [THREE.Object3D, THREE.Object3D] | null } = { bones: null };

  // 缰绳：扁平的皮带（带状网格），宽度方向始终朝向镜头，每帧按贝塞尔曲线更新顶点
  const makeRibbon = (): Ribbon => {
    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array((REIN_SEGMENTS + 1) * 2 * 3), 3);
    const nor = new THREE.BufferAttribute(new Float32Array((REIN_SEGMENTS + 1) * 2 * 3), 3);
    const idx: number[] = [];
    for (let i = 0; i < REIN_SEGMENTS; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    geo.setAttribute('position', pos);
    geo.setAttribute('normal', nor);
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, leatherMat);
    mesh.castShadow = true;
    mesh.frustumCulled = false; // 顶点每帧改变，包围盒不再准确
    root.add(mesh);
    return { pos, nor };
  };
  const reinL = makeRibbon();
  const reinR = makeRibbon();

  let bitL: THREE.Object3D | undefined;
  let bitR: THREE.Object3D | undefined;

  // 临时向量，避免每帧分配
  const bitA = new THREE.Vector3(), bitB = new THREE.Vector3();
  const gripA = new THREE.Vector3(), gripB = new THREE.Vector3();
  const ctrl = new THREE.Vector3();
  const p0 = new THREE.Vector3(), p1 = new THREE.Vector3();
  const mid = new THREE.Vector3(), dir = new THREE.Vector3();

  // 锚点是空节点（挂在马头骨骼下），直接取世界坐标，再转到相机坐标系
  function bitInCamera(obj: THREE.Object3D, out: THREE.Vector3) {
    obj.getWorldPosition(out);
    return camera.worldToLocal(out);
  }

  // 拳心：有手模型时取中指关节的世界坐标，否则用默认握点
  function gripInCamera(fist: { bones: [THREE.Object3D, THREE.Object3D] | null }, hand: THREE.Object3D, fallback: THREE.Vector3, out: THREE.Vector3) {
    if (!fist.bones) return out.copy(hand.position).add(fallback);
    const [a, b] = fist.bones;
    a.getWorldPosition(out);
    b.getWorldPosition(p0);
    out.add(p0).multiplyScalar(0.5);
    return camera.worldToLocal(out);
  }

  // 二次贝塞尔曲线上的点
  function quad(a: THREE.Vector3, s: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3) {
    const u = 1 - t;
    return out.set(
      u * u * a.x + 2 * u * t * s.x + t * t * b.x,
      u * u * a.y + 2 * u * t * s.y + t * t * b.y,
      u * u * a.z + 2 * u * t * s.z + t * t * b.z
    );
  }

  // 沿二次贝塞尔曲线铺一条带子：每个截面两个顶点（左右边），宽度方向与切线垂直，并朝向眼睛（相机在原点）
  const tan = new THREE.Vector3(), view = new THREE.Vector3(), side = new THREE.Vector3(), nrm = new THREE.Vector3();
  function placeRibbon(rb: Ribbon, a: THREE.Vector3, s: THREE.Vector3, b: THREE.Vector3) {
    for (let i = 0; i <= REIN_SEGMENTS; i++) {
      const t = i / REIN_SEGMENTS;
      quad(a, s, b, t, p0);
      // 切线：二次贝塞尔曲线的导数
      tan.set(
        2 * (1 - t) * (s.x - a.x) + 2 * t * (b.x - s.x),
        2 * (1 - t) * (s.y - a.y) + 2 * t * (b.y - s.y),
        2 * (1 - t) * (s.z - a.z) + 2 * t * (b.z - s.z)
      ).normalize();
      view.copy(p0).negate().normalize(); // 从缰绳指向眼睛
      side.crossVectors(tan, view);
      if (side.lengthSq() < 1e-10) side.set(1, 0, 0);
      side.normalize().multiplyScalar(REIN_WIDTH / 2);
      nrm.crossVectors(side, tan).normalize();
      if (nrm.dot(view) < 0) nrm.negate();
      rb.pos.setXYZ(i * 2, p0.x + side.x, p0.y + side.y, p0.z + side.z);
      rb.pos.setXYZ(i * 2 + 1, p0.x - side.x, p0.y - side.y, p0.z - side.z);
      rb.nor.setXYZ(i * 2, nrm.x, nrm.y, nrm.z);
      rb.nor.setXYZ(i * 2 + 1, nrm.x, nrm.y, nrm.z);
    }
    rb.pos.needsUpdate = true;
    rb.nor.needsUpdate = true;
  }

  // 给一只手挂上手模型：左手直接用，右手镜头向右侧镜像一份（父节点 scale.x = -1）
  function attachHand(hand: THREE.Group, side: -1 | 1, fist: { bones: [THREE.Object3D, THREE.Object3D] | null }) {
    if (!template) return;
    const visual = cloneSkinned(template);
    curlFingers(visual);
    visual.traverse(o => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    const holder = new THREE.Group();
    if (side === 1) holder.scale.x = -1;
    holder.add(visual);
    hand.add(holder);
    fist.bones = fistBones(visual);
  }

  return {
    // 绑定马嘴两侧的锚点（加载完马模型后调用）
    setBits(left: THREE.Object3D, right: THREE.Object3D) {
      bitL = left;
      bitR = right;
    },
    // 加载完手模型后调用（传入 GLTFLoader 得到的 scene）
    setHandModel(gltfScene: THREE.Object3D) {
      template = prepareHandTemplate(gltfScene);
      attachHand(handL, -1, fistL);
      attachHand(handR, 1, fistR);
    },
    setVisible(visible: boolean) {
      root.visible = visible;
    },
    // 每帧更新：手随步伐轻轻起伏，缰绳连到锚点
    update(gaitAmount: number, gaitCycle: number) {
      camera.updateMatrixWorld();
      // 手停在屏幕下缘偏内的位置：横向按宽高比取，纵向取画面底部上方一点
      const halfH = HAND_DISTANCE * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const halfW = halfH * camera.aspect;
      const bob = Math.sin(gaitCycle * Math.PI * 2) * 0.008 * gaitAmount;
      const handX = Math.min(0.2, Math.max(0.1, halfW * 0.42));
      const handY = -halfH * 0.8 + bob;
      handL.position.set(-handX, handY, -HAND_DISTANCE);
      handR.position.set(handX, handY, -HAND_DISTANCE);
      handL.rotation.set(0.1, 0, 0.12 + bob * 4);
      handR.rotation.set(0.1, 0, -0.12 - bob * 4);

      if (!bitL || !bitR) return;
      // 手的骨骼位置依赖父节点矩阵，先更新一次
      handL.updateMatrixWorld(true);
      handR.updateMatrixWorld(true);
      gripInCamera(fistL, handL, GRIP, gripA);
      gripInCamera(fistR, handR, GRIP, gripB);
      const a = bitInCamera(bitL, bitA);
      const b = bitInCamera(bitR, bitB);
      // 缰绳中点下垂（二次曲线控制点取两端中点再下移 2 倍下垂量）
      ctrl.addVectors(a, gripA).multiplyScalar(0.5);
      ctrl.y -= REIN_SAG * 2;
      placeRibbon(reinL, a, ctrl, gripA);
      ctrl.addVectors(b, gripB).multiplyScalar(0.5);
      ctrl.y -= REIN_SAG * 2;
      placeRibbon(reinR, b, ctrl, gripB);
    },
  };
}
