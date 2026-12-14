import * as THREE from 'three';

// 远景广告牌：每种树从 8 个方向各拍一帧，排成一张图集（每行一种树，每列一个方向）。
// 远处的树用一个实例化的面片网格代替 3D 模型，每帧根据相机方向选帧，面片始终朝向相机。
// 图集按季节重新烘焙（颜色随季节变化），几何和位置不变。

export const FRAMES = 8; // 每种树的方向数（每 45 度一帧）
export const FRAME_PX = 224; // 每帧的像素边长
export const ROWS = 8; // 每行一个树种变体（与 tree-pool.ts 的 POOL_SIZE 相同）
export const WINDOW_HALF = 7; // 每帧水平覆盖 ±7 米
export const WINDOW_Y_LO = -1; // 每帧竖直覆盖 -1 ~ 12 米，树根在 0 米
export const WINDOW_Y_HI = 12;
const CAMERA_DIST = 60; // 烘焙相机离树的距离（正交相机，距离只影响裁剪）

export interface BillboardTree {
  x: number;
  y: number; // 树根的地面高度
  z: number;
  s: number; // 水平缩放
  sy: number; // 竖直缩放
  rot: number; // 树绕 y 轴的旋转（与 3D 树一致）
  row: number; // 图集的行号（树种/变体）
  tint: number; // 个体色调（乘在图集颜色上）
}

export function createAtlasTarget(): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(FRAMES * FRAME_PX, ROWS * FRAME_PX, { samples: 4, depthBuffer: true });
}

// 烘焙图集：rows[r] 是第 r 行的树（其余行隐藏），每一帧用正交相机从 8 个方向拍。
// scene 里放灯光；图集背景是透明的（alpha = 0），树叶的边缘由 alphaTest 裁掉。
export function renderAtlas(
  renderer: THREE.WebGLRenderer,
  target: THREE.WebGLRenderTarget,
  scene: THREE.Scene,
  rows: THREE.Object3D[]
) {
  const cam = new THREE.OrthographicCamera(-WINDOW_HALF, WINDOW_HALF, WINDOW_HALF, -WINDOW_HALF, 1, 300);
  const center = new THREE.Vector3(0, (WINDOW_Y_LO + WINDOW_Y_HI) / 2, 0);

  const oldTarget = renderer.getRenderTarget();
  const oldAuto = renderer.autoClear;
  const oldClear = renderer.getClearColor(new THREE.Color());
  const oldAlpha = renderer.getClearAlpha();
  const oldViewport = renderer.getViewport(new THREE.Vector4());
  const oldBackground = scene.background;

  scene.background = null;
  renderer.autoClear = false;
  renderer.setRenderTarget(target);
  renderer.setViewport(0, 0, target.width, target.height);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);

  rows.forEach((_, r) => {
    for (let f = 0; f < FRAMES; f++) {
      rows.forEach((o, k) => (o.visible = k === r));
      const a = (f * Math.PI * 2) / FRAMES;
      cam.position.set(center.x + Math.sin(a) * CAMERA_DIST, center.y, center.z + Math.cos(a) * CAMERA_DIST);
      cam.lookAt(center);
      cam.updateMatrixWorld();
      renderer.setViewport(f * FRAME_PX, r * FRAME_PX, FRAME_PX, FRAME_PX);
      renderer.render(scene, cam);
    }
  });

  // 恢复渲染状态
  rows.forEach(o => (o.visible = true));
  renderer.setRenderTarget(oldTarget);
  renderer.setViewport(oldViewport);
  renderer.setClearColor(oldClear, oldAlpha);
  renderer.autoClear = oldAuto;
  scene.background = oldBackground;
}

// 广告牌网格：实例化的面片，顶点着色器里做朝向相机和选帧，片元着色器用图集采样
export function createBillboards(trees: BillboardTree[], atlas: THREE.Texture): THREE.Mesh {
  const n = trees.length;
  const base = new Float32Array(n * 3);
  const params = new Float32Array(n * 4); // rot, s, sy, row
  const tint = new Float32Array(n * 3); // 每棵树的颜色乘数（RGB），季节变化时可以改
  trees.forEach((t, i) => {
    base.set([t.x, t.y, t.z], i * 3);
    params.set([t.rot, t.s, t.sy, t.row], i * 4);
    tint[i * 3] = tint[i * 3 + 1] = tint[i * 3 + 2] = t.tint;
  });

  const plane = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = plane.index;
  geo.setAttribute('position', plane.getAttribute('position'));
  geo.setAttribute('uv', plane.getAttribute('uv'));
  geo.setAttribute('aBase', new THREE.InstancedBufferAttribute(base, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
  geo.instanceCount = n;

  const mat = new THREE.MeshBasicMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide });
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aBase;
attribute vec4 aParams;
attribute vec3 aTint;
varying vec3 vBbTint;`
      )
      .replace(
        '#include <project_vertex>',
        `// 选帧：相机相对树的方向（减去树的旋转），每 45 度一帧
vec3 bToCam = cameraPosition - aBase;
float bAng = atan(bToCam.x, bToCam.z) - aParams.x;
float bFrame = mod(floor(bAng / 0.78539816 + 0.5) + 64.0, 8.0);
// 面片朝向相机：右方向与相机的右方向一致（和烘焙时的图像横向一致）
vec2 bDir = normalize(vec2(bToCam.x, bToCam.z) + vec2(1e-6));
vec3 bRight = vec3(bDir.y, 0.0, -bDir.x);
float bY = (position.y + 0.5) * ${(WINDOW_Y_HI - WINDOW_Y_LO).toFixed(1)} + ${WINDOW_Y_LO.toFixed(1)};
vec3 bWorld = aBase + bRight * (position.x * ${(2 * WINDOW_HALF).toFixed(1)} * aParams.y) + vec3(0.0, bY * aParams.z, 0.0);
vMapUv = vec2((bFrame + uv.x) / ${FRAMES}.0, (aParams.w + uv.y) / ${ROWS}.0);
vBbTint = aTint;
vec4 mvPosition = viewMatrix * vec4(bWorld, 1.0);
gl_Position = projectionMatrix * mvPosition;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBbTint;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= vBbTint;');
  };
  mat.customProgramCacheKey = () => 'billboard-v1';

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; // 实例的包围盒没有计算，直接全部绘制
  return mesh;
}

// 更新每棵广告牌的颜色乘数（RGB，长度 = 树数 × 3）：季节变化时用来区分转色程度
export function setBillboardTints(mesh: THREE.Mesh, tints: Float32Array) {
  const attr = mesh.geometry.getAttribute('aTint') as THREE.InstancedBufferAttribute;
  attr.array.set(tints);
  attr.needsUpdate = true;
}
