// 用法：node tools/prepare-tree.mjs <input.gltf> <output.glb> <targetTris> [texSize]（环境变量 ERR 控制简化误差，默认 0.002）
// 依赖：npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, simplify, textureCompress, weld } from '@gltf-transform/functions';
import sharp from 'sharp';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

const [input, output, targetArg, texArg] = process.argv.slice(2);
const target = Number(targetArg || 8000);
const texSize = Number(texArg || 512);
await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(input);

function triCount(d) {
  let t = 0;
  for (const m of d.getRoot().listMeshes())
    for (const p of m.listPrimitives()) {
      const idx = p.getIndices();
      t += idx ? idx.getCount() / 3 : (p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
    }
  return Math.round(t);
}
const before = triCount(doc);
console.log('before tris', before, 'meshes', doc.getRoot().listMeshes().length, 'prims', doc.getRoot().listMeshes().reduce((a, m) => a + m.listPrimitives().length, 0));

await doc.transform(
  weld(),
  dedup(),
  prune(),
  simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, target / before), error: Number(process.env.ERR || 0.002), lockBorder: false }),
  textureCompress({ encoder: sharp, resize: [texSize, texSize], targetFormat: 'webp' }),
  prune(),
);
for (let k = 0; k < 3; k++) await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: 0.3, error: 0.5, lockBorder: false }));
console.log('after tris', triCount(doc));
await io.write(output, doc);
console.log('wrote', output);
