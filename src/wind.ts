import * as THREE from 'three';

// 统一风场：所有植被共用同一个时间和风向。阵风以锋面的形式沿风向推进，
// 所以远处的树、近处的草、林下的灌木会在同一时刻起伏，看起来是同一阵风。
export const windUniforms = {
  uTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(0.92, 0.39).normalize() },
};

export function setWindTime(t: number) {
  windUniforms.uTime.value = t;
}

let materialId = 0;

// 给材质加风。摆动量 = 阵风强度 × 包络 × 振幅 × (离根部高度 / 参考高度)²：
// 根部不动，越高摆动越大。每个实例的根部世界坐标由 InstancedMesh 的 aWindBase 属性提供（见 scenery.ts）。
//   height  ：达到满幅摆动的高度（米）
//   amp     ：满幅摆动的振幅（米）
//   flutter ：叶片级的小幅颤动（米）
export function applyWind(material: THREE.Material, opts: { height: number; amp: number; flutter?: number }) {
  const local = {
    uWindHeight: { value: opts.height },
    uWindAmp: { value: opts.amp },
    uWindFlutter: { value: opts.flutter ?? 0.04 },
  };
  // 每个材质用唯一的缓存键，避免不同振幅的材质共用同一个着色器程序
  const key = 'wind-' + materialId++;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, windUniforms, local);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindHeight;
uniform float uWindAmp;
uniform float uWindFlutter;
attribute vec3 aWindBase;

vec3 windSway(vec3 base, vec3 p) {
  float hn = clamp((p.y - base.y) / uWindHeight, 0.0, 1.0);
  float bend = hn * hn;
  vec2 side = vec2(-uWindDir.y, uWindDir.x);
  float along = dot(base.xz, uWindDir);
  float across = dot(base.xz, side);
  // 锋面：沿风向推进的长波，加上横向的弯曲，避免成排整齐地摆
  float front = sin(along * 0.11 - uTime * 0.42 + 0.8 * sin(across * 0.05 + uTime * 0.13));
  float roll = 0.45 * sin(across * 0.21 - uTime * 0.85 + along * 0.03);
  float h = fract(sin(dot(base.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float flutter = uWindFlutter * sin(uTime * 2.7 + h * 6.2831);
  float envelope = 0.55 + 0.45 * sin(uTime * 0.09 + along * 0.02);
  float s = (front + roll + flutter) * envelope * uWindAmp * bend;
  vec2 d = uWindDir * s + side * s * 0.3;
  return vec3(d.x, 0.0, d.y);
}
`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 windP = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
windP.xyz += windSway(aWindBase, windP.xyz);
vec4 mvPosition = viewMatrix * windP;
gl_Position = projectionMatrix * mvPosition;`
      );
  };
  material.customProgramCacheKey = () => key;
}
