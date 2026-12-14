import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { LAKE, WATERLINE, lakeOutline, terrainY } from './terrain';

// 厩舎的位置：路线起点北侧、路边外侧
export const STABLE = { x: -30, z: 175 };
export const STABLE_CLEARANCE = 14; // 林地避让半径（米）

// 水面着色器：倒影加轻微波纹扰动，再和深蓝色线性混合。
// 默认的 Reflector 着色器用 overlay 混合，会把倒影染成绿色的平面。
const WaterShader = {
  name: 'LakeWaterShader',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null }
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    varying vec4 vUv;
    void main() {
      vec2 uv = vUv.xy / vUv.w;
      // 静态的细小波纹，让倒影不那么像镜子
      uv += 0.005 * vec2(sin(uv.y * 120.0), cos(uv.x * 95.0));
      vec3 reflection = texture2D(tDiffuse, uv).rgb;
      // 倒影来自渲染目标（线性、未做色调映射），这里和屏幕输出保持一致
      gl_FragColor = vec4(mix(reflection, color, 0.4), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
};

// 湖面：按不规则岸线（lakeOutline）生成平面，用 Reflector 渲染倒影（岸边的树和天空），再用水面着色器上色。
// Reflector 的反射平面取物体自身的旋转，所以这里把物体绕 X 轴转 -90°（平面朝上），几何体放在局部 XY 平面里。
export function createLake(): Reflector {
  // 局部坐标：x 对应世界 x，局部 y = -(世界 z - LAKE.z)（绕 X 轴转 -90° 后 y 翻转到世界 z）
  const shape = new THREE.Shape(
    lakeOutline(WATERLINE, 96).map(p => new THREE.Vector2(p.x - LAKE.x, -(p.y - LAKE.z)))
  );
  const geo = new THREE.ShapeGeometry(shape);
  const water = new Reflector(geo, {
    color: new THREE.Color('#8fc0d6'),
    textureWidth: 512,
    textureHeight: 512,
    clipBias: 0.003,
    multisample: 0,
    shader: WaterShader
  });
  water.rotation.x = -Math.PI / 2;
  water.position.set(LAKE.x, LAKE.level, LAKE.z);
  return water;
}

export function createStable(): THREE.Group {
  const group = new THREE.Group();
  const walls = new THREE.Mesh(
    new THREE.BoxGeometry(12, 4.5, 8),
    new THREE.MeshStandardMaterial({ color: '#9a6b44', roughness: 0.9 })
  );
  walls.position.y = 2.25;
  // 四坡屋顶：四棱锥旋转 45° 后拉伸成矩形底
  const roofGeo = new THREE.ConeGeometry(7.6, 3.2, 4, 1);
  roofGeo.rotateY(Math.PI / 4);
  roofGeo.scale(1.2, 1, 0.75);
  const roof = new THREE.Mesh(roofGeo, new THREE.MeshStandardMaterial({ color: '#5b3b28', roughness: 0.8 }));
  roof.position.y = 4.5 + 1.6;
  walls.castShadow = roof.castShadow = true;
  walls.receiveShadow = roof.receiveShadow = true;
  group.add(walls, roof);
  group.position.set(STABLE.x, terrainY(STABLE.x, STABLE.z), STABLE.z);
  return group;
}
