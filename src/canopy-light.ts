import * as THREE from 'three';
import { windUniforms } from './wind';

// 树冠遮光：沿太阳方向把所有树冠投影到一张图上（世界坐标固定，不跟着骑手移动），
// 地面和土路在片元着色器里查这张图，只对太阳直射光做调制，于是林地里出现透过叶隙的斑驳光影。
// 天光（半球光）不受影响，所以阴影处不会变成纯黑。

// 只有树冠在这个图层上，烘焙时相机只看这个图层，所以不会把地面、树干和马一起画进去
export const CANOPY_LAYER = 1;

// 烘焙结果：太阳视图投影矩阵、树冠遮挡图（1 = 有树冠，0 = 没有）
export const canopyLight = {
  uCanopyMap: { value: null as THREE.Texture | null },
  uSunVP: { value: new THREE.Matrix4() },
};

// 沿太阳方向烘焙树冠图。halfSize 要覆盖整个地面（640 米的正方形投影后约 ±460 米）
export function bakeCanopyLight(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  sunOffset: THREE.Vector3,
  halfSize = 460,
  size = 2048
) {
  const dir = sunOffset.clone().normalize();
  const cam = new THREE.OrthographicCamera(-halfSize, halfSize, halfSize, -halfSize, 1, 3000);
  cam.position.copy(dir).multiplyScalar(1500);
  cam.lookAt(0, 0, 0);
  cam.layers.set(CANOPY_LAYER);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
  canopyLight.uSunVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

  const target = new THREE.WebGLRenderTarget(size, size, { samples: 0, depthBuffer: true });
  const whiteMat = new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide });

  // 临时改动场景（渲染完恢复）：统一白色、黑色背景、关闭雾和阴影自动更新
  const oldOverride = scene.overrideMaterial;
  const oldBackground = scene.background;
  const oldFog = scene.fog;
  const oldAutoUpdate = renderer.shadowMap.autoUpdate;
  const oldTarget = renderer.getRenderTarget();
  const oldClear = renderer.getClearColor(new THREE.Color());
  const oldAlpha = renderer.getClearAlpha();

  scene.overrideMaterial = whiteMat;
  scene.background = new THREE.Color(0x000000);
  scene.fog = null;
  renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(0x000000, 1);
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, cam);

  renderer.setRenderTarget(oldTarget);
  renderer.setClearColor(oldClear, oldAlpha);
  renderer.shadowMap.autoUpdate = oldAutoUpdate;
  scene.overrideMaterial = oldOverride;
  scene.background = oldBackground;
  scene.fog = oldFog;
  whiteMat.dispose();

  canopyLight.uCanopyMap.value = target.texture;
}

// 给材质加上树冠遮光。会在材质已有的 onBeforeCompile 之后执行，所以不会覆盖其他着色器改动。
// 需要材质的顶点着色器里能拿到世界坐标（这里用 vCanopyWorld）。
export function applyCanopyLight(material: THREE.MeshStandardMaterial) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    Object.assign(shader.uniforms, {
      uCanopyMap: canopyLight.uCanopyMap,
      uSunVP: canopyLight.uSunVP,
      uTime: windUniforms.uTime,
      uWindDir: windUniforms.uWindDir,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCanopyWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uCanopyMap;
uniform mat4 uSunVP;
uniform float uTime;
uniform vec2 uWindDir;
varying vec3 vCanopyWorld;

// 值噪声：用来生成斑驳光斑的形状
float cHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), u.x), mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), u.x), u.y);
}`
      )
      .replace(
        '#include <aomap_fragment>',
        `// 树冠遮挡：把地面点沿太阳方向投影到烘焙图上查询
{
  vec4 lp = uSunVP * vec4(vCanopyWorld, 1.0);
  vec2 luv = lp.xy * 0.5 + 0.5;
  float inside = step(0.0, luv.x) * step(luv.x, 1.0) * step(0.0, luv.y) * step(luv.y, 1.0);
  float occ = texture2D(uCanopyMap, luv).r * inside;
  // 光斑：两层噪声，随风缓慢漂移（阳光透过树叶的斑块会随风移动）
  vec2 dp = vCanopyWorld.xz + uWindDir * uTime * 0.25;
  float n = 0.6 * cNoise(dp * 0.9) + 0.4 * cNoise(dp * 2.3 + 7.1);
  float sunPatch = smoothstep(0.42, 0.6, n);
  float sunFactor = mix(1.0, mix(0.22, 1.0, sunPatch), occ);
  reflectedLight.directDiffuse *= sunFactor;
}
#include <aomap_fragment>`
      );
  };
}
