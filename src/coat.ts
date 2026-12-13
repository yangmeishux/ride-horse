import * as THREE from 'three';
import { mulberry32 } from './rng';

// 毛色：把原始贴图转成灰度，再和色调相乘。原始贴图是“茶色”，所以茶色仅需轻微调整。
export type CoatKey = 'bay' | 'silver' | 'black' | 'copper' | 'white' | 'pinto';

export const COATS: Record<CoatKey, { label: string; tint: string; gain: number; spots?: boolean }> = {
  bay: { label: '茶', tint: '#c4915e', gain: 2.6 },
  silver: { label: '银灰', tint: '#c9ced4', gain: 1.9 },
  black: { label: '黑', tint: '#4a4540', gain: 1.3 },
  copper: { label: '铜色', tint: '#d77a3c', gain: 2.5 },
  white: { label: '白', tint: '#f1efe8', gain: 2.8 },
  pinto: { label: '斑点', tint: '#c4915e', gain: 2.6, spots: true }
};

export interface CoatController {
  apply(key: CoatKey): void;
}

// 对马身材质（名为 HorseCoat）替换贴图；马鬃、蹄、衔铁等材质保持不变
export function createCoatController(model: THREE.Object3D): CoatController {
  const targets: THREE.MeshStandardMaterial[] = [];
  model.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.material instanceof THREE.MeshStandardMaterial && mesh.material.name === 'HorseCoat') {
      if (!targets.includes(mesh.material)) targets.push(mesh.material);
    }
  });
  const original = targets[0]?.map ?? null;
  const originalColor = targets[0]?.color.clone() ?? new THREE.Color(1, 1, 1);
  const cache = new Map<CoatKey, THREE.CanvasTexture>();

  function build(key: CoatKey): THREE.CanvasTexture | null {
    const source = original?.image as CanvasImageSource | undefined;
    if (!source) return null;
    const w = (source as HTMLImageElement).naturalWidth || (source as ImageBitmap).width;
    const h = (source as HTMLImageElement).naturalHeight || (source as ImageBitmap).height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const def = COATS[key];

    // 灰度 + 亮度，再用色调相乘
    const drawGray = (target: CanvasRenderingContext2D) => {
      target.filter = `grayscale(1) brightness(${def.gain})`;
      target.drawImage(source, 0, 0, w, h);
      target.filter = 'none';
      target.globalCompositeOperation = 'multiply';
      target.fillStyle = def.tint;
      target.fillRect(0, 0, w, h);
      target.globalCompositeOperation = 'source-over';
    };

    if (def.spots) {
      // 斑点：白底，随机椭圆区域里显示茶色
      ctx.fillStyle = '#f3f1ea';
      ctx.fillRect(0, 0, w, h);
      const rand = mulberry32(4411);
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < 26; i++) {
        ctx.ellipse(rand() * w, rand() * h, w * (0.04 + rand() * 0.09), h * (0.03 + rand() * 0.07), rand() * Math.PI, 0, Math.PI * 2);
      }
      ctx.clip();
      drawGray(ctx);
      ctx.restore();
    } else {
      drawGray(ctx);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = false; // 与 GLTF 贴图的 UV 方向一致
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  return {
    apply(key) {
      for (const material of targets) {
        // 材质自带深褐色的 baseColorFactor，会把贴图染成茶色；换毛色时改为白色，只保留贴图的明暗
        if (key === 'bay') {
          material.map = original;
          material.color.copy(originalColor);
        } else {
          material.color.set('#ffffff');
          let texture = cache.get(key) ?? null;
          if (!texture) {
            texture = build(key);
            if (texture) cache.set(key, texture);
          }
          material.map = texture ?? original;
        }
        material.needsUpdate = true;
      }
    }
  };
}
