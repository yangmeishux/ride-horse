import * as THREE from 'three';

// 太阳方向（世界坐标，指向太阳）。与 main.ts 中的 SUN_OFFSET 方向一致，云层的光照依赖它。
export const SUN_DIRECTION = new THREE.Vector3(-40, 80, 30).normalize();

// 天空穹顶：蓝色渐变（地平线处为大气散射的雾色，天顶为深蓝），太阳光晕，
// 以及按太阳方向着光的积云。穹顶跟随相机移动，始终位于远处；深度固定在远平面，所有物体都画在它前面。
const vertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }`;

const fragmentShader = /* glsl */ `
  uniform vec3 zenithColor;
  uniform vec3 horizonColor;
  uniform float cloudCover;
  uniform vec3 sunDir;
  varying vec3 vDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 6; i++) {
      v += a * noise(p);
      p = p * 2.07 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }
  // 云密度：大尺度形状 + 小尺度细节（让边缘有絮状的起伏）
  float cloudDensity(vec2 p) {
    float base = fbm(p);
    float detail = fbm(p * 3.3 + vec2(5.0, 2.0));
    return base + 0.22 * detail - 0.12;
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = clamp(d.y, 0.0, 1.0);
    vec3 col = mix(horizonColor, zenithColor, pow(h, 0.42));

    // 太阳光晕：近处偏暖的散射光，中心一个小而亮的光斑
    float sunAmt = max(dot(d, normalize(sunDir)), 0.0);
    col += vec3(1.0, 0.9, 0.7) * (pow(sunAmt, 5.0) * 0.18 + pow(sunAmt, 80.0) * 0.8);

    // 云：投影到平面上采样，越靠近地平线越扁、越淡
    vec2 uv = d.xz / (d.y + 0.08) * 0.9 + vec2(3.0, 1.0);
    float dens = cloudDensity(uv);
    float cover = smoothstep(cloudCover, cloudCover + 0.22, dens) * smoothstep(0.02, 0.28, d.y);

    // 着光：朝太阳方向偏移采样，比太阳方向更密的一侧更暗（背阳面），朝阳面更亮
    vec2 sunStep = normalize(sunDir.xz + 1e-4) * 0.09;
    float densToSun = cloudDensity(uv + sunStep);
    float shade = clamp(1.0 - (densToSun - dens) * 2.5, 0.55, 1.0);
    vec3 cloudLit = mix(vec3(0.7, 0.74, 0.8), vec3(1.0, 0.985, 0.95), shade);
    cloudLit += vec3(1.0, 0.85, 0.6) * pow(sunAmt, 4.0) * 0.25;
    col = mix(col, cloudLit, cover * 0.95);

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }`;

export function createSky(radius = 700, sunDirection = SUN_DIRECTION) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      zenithColor: { value: new THREE.Color('#2a66b5') },
      horizonColor: { value: new THREE.Color('#cfe0ea') },
      cloudCover: { value: 0.5 },
      sunDir: { value: sunDirection.clone() }
    },
    vertexShader,
    fragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 16), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;

  function setPalette(zenith: string, horizon: string, cloudCover: number) {
    material.uniforms.zenithColor.value.set(zenith);
    material.uniforms.horizonColor.value.set(horizon);
    material.uniforms.cloudCover.value = cloudCover;
  }
  return { mesh, setPalette };
}

// 天空环境贴图：用天空穹顶加一块地面渲染成立方体贴图（PMREM），
// 让物体的环境反射和环境光颜色跟随天空和季节变化。
export function createSkyEnvironment(renderer: THREE.WebGLRenderer, sunDirection = SUN_DIRECTION) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const sky = createSky(400, sunDirection); // 半径小于 PMREM 的远裁剪面
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(380, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#5a7a3c' })
  );
  ground.position.y = -0.5;
  envScene.add(sky.mesh, ground);

  let current: THREE.WebGLRenderTarget | null = null;
  return {
    update(zenith: string, horizon: string, cloudCover: number, groundColor: string): THREE.Texture {
      sky.setPalette(zenith, horizon, cloudCover);
      (ground.material as THREE.MeshBasicMaterial).color.set(groundColor);
      const next = pmrem.fromScene(envScene, 0.02, 0.1, 1000);
      current?.dispose();
      current = next;
      return next.texture;
    }
  };
}
