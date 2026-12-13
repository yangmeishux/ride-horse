import * as THREE from 'three';
import { mulberry32 } from './rng';

// 草地细节纹理：2 米见方、可无缝平铺。
// 用大量细小的草叶笔触画出高度图，再由高度图推导法线（让草叶有凹凸感）；
// 反照率（明暗）同时画上草叶的明暗变化和少量枯叶、土粒的小点。颜色仍由地形顶点色决定。
export function makeGrassDetail(size = 512, seed = 97): { albedo: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
  const rand = mulberry32(seed);
  const albedoCanvas = document.createElement('canvas');
  const heightCanvas = document.createElement('canvas');
  albedoCanvas.width = albedoCanvas.height = size;
  heightCanvas.width = heightCanvas.height = size;
  const ac = albedoCanvas.getContext('2d')!;
  const hc = heightCanvas.getContext('2d')!;
  ac.fillStyle = '#b4b4b4';
  ac.fillRect(0, 0, size, size);
  hc.fillStyle = '#000';
  hc.fillRect(0, 0, size, size);
  ac.lineCap = hc.lineCap = 'round';

  // 草叶：短而细的笔触，带轻微弯曲；每个笔触在四个方向各画一次，保证边缘无缝
  const blades = 9000;
  const offsets = [-size, 0, size];
  for (let i = 0; i < blades; i++) {
    const x = rand() * size, y = rand() * size;
    const len = 10 + rand() * 30;
    const lean = (rand() - 0.5) * 9;
    const width = 1 + rand() * 1.4;
    const shade = Math.round((150 + rand() * 105) * 1); // 明暗：约 0.59 ~ 1.0
    const height = Math.round(90 + rand() * 165);
    for (const dx of offsets) {
      for (const dy of offsets) {
        const bx = x + dx, by = y + dy;
        // 只绘制落在画布附近的笔触，减少无效绘制
        if (bx < -40 || bx > size + 40 || by < -40 || by > size + 40) continue;
        ac.strokeStyle = `rgb(${shade},${shade},${shade})`;
        hc.strokeStyle = `rgb(${height},${height},${height})`;
        ac.lineWidth = hc.lineWidth = width;
        for (const ctx of [ac, hc]) {
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(bx + lean * 0.5, by - len * 0.5, bx + lean, by - len);
          ctx.stroke();
        }
      }
    }
  }

  // 枯叶和土粒：深色小点，打破草地的规整感
  for (let i = 0; i < 420; i++) {
    const x = rand() * size, y = rand() * size;
    const r = 0.8 + rand() * 1.8;
    const v = Math.round(60 + rand() * 60);
    ac.fillStyle = `rgb(${v},${Math.round(v * 0.85)},${Math.round(v * 0.6)})`;
    ac.beginPath();
    ac.ellipse(x, y, r * 1.4, r, rand() * Math.PI, 0, Math.PI * 2);
    ac.fill();
  }

  // 高度图 -> 法线图（Sobel，边缘取模平铺）
  const hData = hc.getImageData(0, 0, size, size).data;
  const H = (x: number, y: number) => hData[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = normalCanvas.height = size;
  const nc = normalCanvas.getContext('2d')!;
  const out = nc.createImageData(size, size);
  const strength = 5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      out.data[o] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      out.data[o + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
      out.data[o + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      out.data[o + 3] = 255;
    }
  }
  nc.putImageData(out, 0, 0);

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;
  const normal = new THREE.CanvasTexture(normalCanvas);
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.anisotropy = 8;
  return { albedo, normal };
}
