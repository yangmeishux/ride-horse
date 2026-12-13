import * as THREE from 'three';
import { mulberry32 } from './rng';

const smooth = (t: number) => t * t * (3 - 2 * t);

// 加载可平铺的外部贴图（Poly Haven CC0）。颜色贴图用 sRGB，法线等数据贴图传 srgb = false。
export function loadRepeatTexture(url: string, srgb = true): THREE.Texture {
  const tex = new THREE.TextureLoader().load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// 可无缝平铺的灰度噪声贴图：几层不同频率的值噪声叠加。
// 只提供明暗变化，颜色由材质的 color / vertexColors 决定（作为乘数使用，所以不做 sRGB 解码）。
export function makeNoiseTexture(seed: number, lo: number, hi: number, size = 256): THREE.DataTexture {
  const rand = mulberry32(seed);
  const octaves = [4, 8, 16, 32, 64];
  const weights = [0.35, 0.25, 0.2, 0.12, 0.08];
  // 每层一个 n×n 的随机格点，取模保证边缘连续
  const grids = octaves.map(n => Float32Array.from({ length: n * n }, () => rand()));
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (let k = 0; k < octaves.length; k++) {
        const n = octaves[k], g = grids[k];
        const fx = (x / size) * n, fy = (y / size) * n;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = smooth(fx - x0), ty = smooth(fy - y0);
        const at = (ix: number, iy: number) => g[((iy % n + n) % n) * n + ((ix % n + n) % n)];
        const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
        const bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
        v += weights[k] * (top + (bot - top) * ty);
      }
      const t = Math.min(1, Math.max(0, v));
      const byte = Math.round((lo + (hi - lo) * t) * 255);
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = byte;
      data[i + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// 叶片贴图：白色叶形（带透明通道），中脉略深，边缘有轻微的明暗变化。
// 材质的 color 和实例颜色会相乘，所以这里只提供形状和纹理。
export function makeLeafTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size * 2;
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width, h = canvas.height;

  // 叶形：上下两端尖、中间宽的椭圆，用两条贝塞尔曲线围成
  ctx.beginPath();
  ctx.moveTo(w / 2, h * 0.02);
  ctx.bezierCurveTo(w * 0.98, h * 0.25, w * 0.92, h * 0.78, w / 2, h * 0.98);
  ctx.bezierCurveTo(w * 0.08, h * 0.78, w * 0.02, h * 0.25, w / 2, h * 0.02);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#e4ebe0');
  grad.addColorStop(0.5, '#ffffff');
  grad.addColorStop(1, '#eef3ea');
  ctx.fillStyle = grad;
  ctx.fill();

  // 中脉和侧脉
  ctx.strokeStyle = 'rgba(200,210,190,0.9)';
  ctx.lineWidth = Math.max(1, w * 0.03);
  ctx.beginPath();
  ctx.moveTo(w / 2, h * 0.08);
  ctx.lineTo(w / 2, h * 0.92);
  ctx.stroke();
  ctx.lineWidth = Math.max(1, w * 0.012);
  for (let i = 1; i <= 5; i++) {
    const y = h * (0.15 + i * 0.13);
    ctx.beginPath();
    ctx.moveTo(w / 2, y);
    ctx.lineTo(w * 0.15, y - h * 0.06);
    ctx.moveTo(w / 2, y);
    ctx.lineTo(w * 0.85, y - h * 0.06);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
