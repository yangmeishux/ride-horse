import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// 色彩分级：饱和度、对比度、轻微暖色高光和暗角。在色调映射之后（sRGB 空间）处理。
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    saturation: { value: 0.94 },
    contrast: { value: 1.08 },
    warmth: { value: 0.015 },
    vignette: { value: 0.22 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float saturation;
    uniform float contrast;
    uniform float warmth;
    uniform float vignette;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, saturation);
      col = (col - 0.5) * contrast + 0.5;
      // 高光偏暖、阴影偏冷
      col += vec3(warmth, warmth * 0.4, -warmth) * smoothstep(0.35, 0.9, l);
      float d = length(vUv - 0.5);
      col *= mix(1.0, 1.0 - vignette, smoothstep(0.35, 0.8, d));
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }`
};

export interface PostFx {
  render(): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  setCamera(camera: THREE.Camera): void;
}

// 渲染流程：场景 → 环境光遮蔽（GTAO）→ 色调映射与 sRGB 输出 → 色彩分级与暗角
// 渲染目标使用 4 倍多重采样的半精度浮点缓冲，保留抗锯齿，同时便于后期处理。
export function createPostFx(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  pixelRatio: number
): PostFx {
  const target = new THREE.WebGLRenderTarget(width * pixelRatio, height * pixelRatio, {
    type: THREE.HalfFloatType,
    samples: 4
  });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // 环境光遮蔽：树根、马腿、墙角等接触处变暗
  const ao = new GTAOPass(scene, camera, width, height);
  ao.output = GTAOPass.OUTPUT.Default;
  ao.blendIntensity = 0.85;
  ao.updateGtaoMaterial({ radius: 0.7, distanceExponent: 1.5, thickness: 1.2, scale: 1.0, samples: 12 });
  composer.addPass(ao);

  composer.addPass(new OutputPass());
  composer.addPass(new ShaderPass(GradeShader));

  return {
    render() {
      composer.render();
    },
    setSize(w, h, pr) {
      // EffectComposer 会把新尺寸同步给每个通道（包括 GTAO），这里不需要再单独设置
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
    },
    setCamera(next) {
      renderPass.camera = next;
      ao.camera = next;
    }
  };
}
