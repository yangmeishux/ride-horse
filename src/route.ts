import * as THREE from 'three';
import { terrainY } from './terrain';
import { loadRepeatTexture } from './textures';
import { applyCanopyLight } from './canopy-light';

// 路线控制点（x,z，单位米）：一圈林间小路，半径有大有小，绕过湖和厩舎。
// 控制点比较密，并在下面加上确定性的小幅摆动，让路线有自然的弯曲，而不是规整的椭圆。
const CONTROL: Array<[number, number]> = [
  [0, 150], [48, 146], [92, 128], [124, 104], [138, 72],
  [146, 40], [140, 6], [124, -30], [112, -68], [78, -98],
  [38, -118], [-6, -108], [-44, -120], [-80, -98], [-104, -70],
  [-118, -34], [-132, 4], [-124, 44], [-112, 80], [-82, 116],
  [-44, 140], [-20, 150]
];
const WIGGLE = 5; // 控制点摆动幅度（米）

// 每个控制点的确定性偏移（不依赖随机数，每次生成结果一致）
function wiggled(i: number, x: number, z: number): [number, number] {
  return [x + Math.sin(i * 2.3 + 0.4) * WIGGLE, z + Math.cos(i * 1.7 + 1.1) * WIGGLE];
}

export interface Route {
  curve: THREE.SplineCurve;
  length: number;
  // 按进度 u（0~1，按弧长）取平面位置
  point(u: number): THREE.Vector2;
  // 按进度 u 取坡度（正值为上坡）
  gradeAt(u: number): number;
}

export function createRoute(): Route {
  // SplineCurve 没有 closed 属性，首尾重复一个点来闭合环线
  const wiggledPoints = CONTROL.map(([x, z], i) => wiggled(i, x, z));
  const points = [...wiggledPoints, wiggledPoints[0]].map(([x, z]) => new THREE.Vector2(x, z));
  const curve = new THREE.SplineCurve(points);
  const length = curve.getLength();
  const wrap = (u: number) => ((u % 1) + 1) % 1;

  const route: Route = {
    curve,
    length,
    point: u => curve.getPointAt(wrap(u)),
    gradeAt(u) {
      const span = 4 / length;
      const a = route.point(u - span), b = route.point(u + span);
      return (terrainY(b.x, b.y) - terrainY(a.x, a.y)) / 8;
    }
  };
  return route;
}

// 把路线画成一条土路。路面分三段：中间实色，两侧用顶点透明度逐渐淡出到草地，
// 所以路的边缘没有清晰的线，而是慢慢过渡进草地。同时返回采样点，供植被避让路线使用。
export function buildTrail(route: Route): { mesh: THREE.Mesh; samples: THREE.Vector2[] } {
  const N = Math.ceil(route.length / 2);
  const samples = route.curve.getSpacedPoints(N);
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let along = 0; // 沿路线的累计长度（米），用于土路纹理的纵向平铺

  // 每个采样点 4 个顶点：外左、内左、内右、外右（x 轴方向为横向）
  samples.forEach((p, i) => {
    const a = samples[Math.max(0, i - 1)], b = samples[Math.min(N, i + 1)];
    const tx = b.x - a.x, tz = b.y - a.y;
    const len = Math.hypot(tx, tz) || 1;
    if (i > 0) along += samples[i].distanceTo(samples[i - 1]);
    // 路面宽度沿路变化（约 1.6~3.2 米），不是一条等宽的带子
    const width = 2.4 + 0.5 * Math.sin(i * 0.35) + 0.3 * Math.sin(i * 0.91 + 1.3);
    const core = width / 2 * 0.8; // 实色部分的半宽
    const outer = width / 2 + 1.8; // 淡出到完全透明的半宽
    const nx = -tz / len, nz = tx / len;
    const v = along / 3; // 约 3 米重复一次
    // [横向偏移, 透明度]：外左、内左、内右、外右
    const rows: Array<[number, number]> = [[-outer, 0], [-core, 1], [core, 1], [outer, 0]];
    for (const [off, alpha] of rows) {
      // 每个顶点都跟随地形高度（横向约 3 米内地面会起伏），否则一侧会被地面盖住，另一侧悬空
      const vx = p.x + nx * off, vz = p.y + nz * off;
      const y = terrainY(vx, vz) + 0.08; // 略高于地面，避免闪烁
      positions.push(vx, y, vz);
      uvs.push((off + outer) / 3, v); // 横向、纵向各约 3 米一个土路贴图
      const shade = 0.94 + 0.06 * Math.sin(i * 1.7 + off * 2.3);
      // 颜色由土路贴图提供，顶点色只负责明暗和边缘透明度
      colors.push(shade * 0.8, shade * 0.8, shade * 0.8, alpha); // 0.8：压暗一点，接近原来的土色
    }
    if (i < N) {
      const k = i * 4;
      // 三段四边形：外左→内左、内左→内右、内右→外右
      indices.push(k, k + 4, k + 1, k + 1, k + 4, k + 5);
      indices.push(k + 1, k + 5, k + 2, k + 2, k + 5, k + 6);
      indices.push(k + 2, k + 6, k + 3, k + 3, k + 6, k + 7);
    }
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // 土路贴图：Poly Haven dirt_floor（CC0）
  const dirt = loadRepeatTexture('/textures/ground/dirt_floor_diffuse.jpg');
  // 顶点颜色带透明度：中间不透明，边缘透明，形成渐变而不是硬边
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    map: dirt,
    roughness: 1,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  applyCanopyLight(mat); // 土路也要有树冠的斑驳光影
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 1;
  return { mesh, samples: samples.slice(0, N) };
}
