import * as THREE from 'three';
import { SEASONS, Season } from './season';
import { makeGrassDetail } from './grass-detail';
import { loadRepeatTexture } from './textures';
import { applyCanopyLight } from './canopy-light';

// 湖：中心、基准半径（盆地外缘）、水面高度。实际岸线半径 = r × 岸线形状系数（见 lakeShape）。
export const LAKE = { x: 82, z: -45, r: 24, level: -0.6 };
// 水面位置：湖盆在归一化距离 √0.8 处与水面相交
export const WATERLINE = Math.sqrt(0.8);
// 平均水面半径（用于标注位置等）
export const LAKE_WATER_RADIUS = LAKE.r * WATERLINE;

// 岸线形状：湖的半径随方向起伏（不是正圆），几组不同频率的正弦叠加，形成湾和突出的岬角。系数在 0.79~1.22 之间。
export function lakeShape(theta: number): number {
  return (
    1 +
    0.1 * Math.sin(3 * theta + 0.7) +
    0.06 * Math.sin(5 * theta + 2.1) +
    0.035 * Math.sin(8 * theta + 0.4) +
    0.02 * Math.sin(13 * theta + 1.3)
  );
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// 点到湖岸的归一化距离：水面线为 WATERLINE，湖盆外缘为 1
export function lakeRatio(x: number, z: number): number {
  const dx = x - LAKE.x, dz = z - LAKE.z;
  return Math.hypot(dx, dz) / (LAKE.r * lakeShape(Math.atan2(dz, dx)));
}

// 沿某个归一化距离（默认为水面线）得到的闭合轮廓，x/z 为世界坐标
export function lakeOutline(ratio = WATERLINE, segments = 96): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const r = LAKE.r * lakeShape(theta) * ratio;
    out.push(new THREE.Vector2(LAKE.x + Math.cos(theta) * r, LAKE.z + Math.sin(theta) * r));
  }
  return out;
}

// 程序化地形（单位：米）。几组低频正弦叠加，再加一个小山包和一个湖盆。
// 地面网格、马的贴地高度、林地摆放都用这一个函数，保证一致。
export function terrainY(x: number, z: number): number {
  const hills =
    2.2 * Math.sin(x * 0.021 + 0.6) * Math.cos(z * 0.017) +
    1.2 * Math.sin((x + z) * 0.037 + 1.3) +
    0.7 * Math.sin(z * 0.05 - x * 0.03);
  const mound = 3.5 * Math.exp(-((x - 120) ** 2 + (z + 40) ** 2) / (2 * 45 ** 2));
  let h = hills + mound;

  // 湖盆：中心低、外缘逐渐回到原来的地形（按不规则岸线计算，水面线刚好在 WATERLINE 处）
  const dr = lakeRatio(x, z);
  if (dr < 1.25) {
    const bowl = -1.4 + 1.0 * dr * dr;
    const t = Math.min(1, Math.max(0, (dr - 1.0) / 0.25));
    h = bowl + (h - bowl) * t * t * (3 - 2 * t);
  }
  return h;
}

// 裸土斑块：几组不同频率的正弦叠加后做阈值，得到不规则、边缘柔和的斑块（约 5~15 米）
function dirtPatch(x: number, z: number): number {
  const n =
    0.5 +
    0.28 * Math.sin(x * 0.13 + 1.7 * Math.cos(z * 0.11)) +
    0.2 * Math.sin(z * 0.21 - x * 0.17 + 0.4) +
    0.12 * Math.sin(x * 0.47 + z * 0.39);
  const t = Math.min(1, Math.max(0, (n - 0.8) / 0.12));
  return t * t * (3 - 2 * t);
}

export function createGround(size = 640, segments = 320) {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2); // 平面从 XY 转到 XZ，y 为高度
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  // 每个顶点的草色混合系数（0 为深色，1 为浅色），换季节时复用
  const mix = new Float32Array(pos.count);
  // 每个顶点的裸土斑块强度（0 无，1 全是土），换季节时复用
  const dirt = new Float32Array(pos.count);
  // 湖岸湿润度（0 干，1 湿）：水线附近的湿泥带，向外逐渐变干
  const wet = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    pos.setY(i, terrainY(x, z));
    // 草色随位置轻微变化，避免大片单一颜色
    mix[i] = 0.5 + 0.5 * Math.sin(x * 0.09 + z * 0.05) * Math.cos(z * 0.12 - x * 0.04);
    dirt[i] = dirtPatch(x, z);
    const r = lakeRatio(x, z);
    wet[i] = smoothstep(WATERLINE - 0.04, WATERLINE + 0.02, r) * (1 - smoothstep(0.98, 1.16, r));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aDirt', new THREE.BufferAttribute(dirt, 1));
  geo.computeVertexNormals();

  // 草地细节：2 米一个平铺单元，草叶明暗叠加在顶点色上，法线图让草叶有凹凸感
  const detail = makeGrassDetail();
  detail.albedo.repeat.set(size / 2, size / 2);
  detail.normal.repeat.set(size / 2, size / 2);
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: detail.albedo,
    normalMap: detail.normal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 1,
    metalness: 0
  });

  // Poly Haven CC0 贴图叠加（在顶点色之后）：
  //   草甸斑驳：grass_ground 的明暗（只取亮度，颜色仍由顶点色决定），打破草地的单一感
  //   林下落叶：leaves_forest_ground 替换裸土斑块，按 aDirt 遮罩混合
  const mottle = loadRepeatTexture('/textures/ground/grass_ground_diffuse.jpg');
  const leaves = loadRepeatTexture('/textures/ground/leaves_forest_ground_diffuse.jpg');
  material.onBeforeCompile = shader => {
    shader.uniforms.uMottle = { value: mottle };
    shader.uniforms.uLeaves = { value: leaves };
    shader.uniforms.uGroundSize = { value: size };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDirt;\nvarying float vDirt;\nvarying vec2 vGroundUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvDirt = aDirt;\nvGroundUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uMottle;
uniform sampler2D uLeaves;
uniform float uGroundSize;
varying float vDirt;
varying vec2 vGroundUv;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec2 gp = vGroundUv * uGroundSize;
// 草甸斑驳：约 4 米一个单元，取亮度（0.122 是贴图的平均线性亮度，用来归一化）
float mottle = dot(texture2D(uMottle, gp / 4.0).rgb, vec3(0.2126, 0.7152, 0.0722)) / 0.122;
diffuseColor.rgb *= mix(vec3(1.0), vec3(mottle), 0.5);
// 林下落叶：约 3 米一个单元，按 aDirt 遮罩覆盖到草地上
vec3 leafCol = texture2D(uLeaves, gp / 3.0).rgb;
diffuseColor.rgb = mix(diffuseColor.rgb, leafCol * 0.8, vDirt * 0.65);`
      );
  };
  applyCanopyLight(material); // 树冠遮光：林中斑驳的太阳光斑
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;

  const dark = new THREE.Color(), light = new THREE.Color(), soil = new THREE.Color(), mud = new THREE.Color(), tmp = new THREE.Color();
  function setSeason(season: Season) {
    const palette = SEASONS[season];
    dark.set(palette.groundDark);
    light.set(palette.groundLight);
    soil.set(palette.dirt);
    // 湿泥比土色更深、更暗
    mud.set(palette.dirt).multiplyScalar(0.55);
    for (let i = 0; i < mix.length; i++) {
      tmp.copy(dark).lerp(light, mix[i]);
      tmp.lerp(soil, dirt[i] * palette.dirtAmount);
      tmp.lerp(mud, wet[i] * 0.85);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.attributes.color.needsUpdate = true;
  }
  setSeason('normal');
  return { mesh, setSeason };
}
