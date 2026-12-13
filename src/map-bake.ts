import * as THREE from 'three';

// 小地图底图：用正交相机从正上方把 3D 场景渲染一次，得到一张俯视的真实图片。
// 树、路、湖和草地都来自同一份 3D 场景，所以地图和画面一致。

export interface BakeOptions {
  size: number; // 输出图片的边长（像素）
  centerX: number; // 俯视范围的中心（世界坐标，x/z）
  centerZ: number;
  halfSize: number; // 俯视范围的半边长（米）
  sky: string; // 背景颜色
  hide: THREE.Object3D[]; // 渲染底图时需要隐藏的对象（天空、马、骑手相机等）
}

// 返回 JPEG 的 data URL。世界坐标 x 对应图片左右方向，z 对应图片上下方向（上方为 -z），
// 与地图 SVG 的 viewBox（x: -180..180，y: -170..190，即 z）一致。
export function bakeTopDown(renderer: THREE.WebGLRenderer, scene: THREE.Scene, opts: BakeOptions): string {
  const { size, centerX, centerZ, halfSize } = opts;
  const cam = new THREE.OrthographicCamera(-halfSize, halfSize, halfSize, -halfSize, 1, 2000);
  cam.position.set(centerX, 900, centerZ);
  cam.up.set(0, 0, -1); // 屏幕上方朝向 -z，与 SVG 的 y 方向一致
  cam.lookAt(centerX, 0, centerZ);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);

  const target = new THREE.WebGLRenderTarget(size, size, { samples: 0 });
  target.texture.colorSpace = THREE.SRGBColorSpace; // 让输出按 sRGB 编码，颜色与画面一致

  // 临时隐藏不需要的对象，并关掉雾，渲染完再恢复
  const hidden = opts.hide.map(o => [o, o.visible] as const);
  for (const o of opts.hide) o.visible = false;
  const oldBackground = scene.background;
  const oldFog = scene.fog;
  const oldTarget = renderer.getRenderTarget();
  scene.background = new THREE.Color(opts.sky);
  scene.fog = null;

  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, cam);

  // 读出像素（OpenGL 的行序是从下往上，需要翻转）
  const raw = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(target, 0, 0, size, size, raw);

  renderer.setRenderTarget(oldTarget);
  scene.background = oldBackground;
  scene.fog = oldFog;
  for (const [o, v] of hidden) o.visible = v;
  target.dispose();

  const flipped = new Uint8ClampedArray(size * size * 4);
  const row = size * 4;
  for (let y = 0; y < size; y++) {
    flipped.set(raw.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.putImageData(new ImageData(flipped, size, size), 0, 0);
  return canvas.toDataURL('image/jpeg', 0.9);
}
