// Drop animation channels that never leave the node's rest value (Blender's forced sampling writes T/R/S for all 65 bones).
import { NodeIO } from '@gltf-transform/core';
import { prune } from '@gltf-transform/functions';
const io = new NodeIO(); const doc = await io.read(process.argv[2]); let kept = 0, dropped = 0;
for (const anim of doc.getRoot().listAnimations()) for (const ch of anim.listChannels()) {
  const node = ch.getTargetNode(), path = ch.getTargetPath(), out = ch.getSampler().getOutput().getArray();
  const rest = path === 'translation' ? node.getTranslation() : path === 'rotation' ? node.getRotation() : node.getScale();
  const k = rest.length; let same = true;
  for (let i = 0; i < out.length && same; i++) if (Math.abs(out[i] - rest[i % k]) > 1e-5 && !(path === 'rotation' && Math.abs(out[i] + rest[i % k]) < 1e-5)) same = false;
  if (same && !/^mixamorigHips$/.test(node.getName())) { ch.dispose(); dropped++; } else kept++;   // applyBb reads its timeline from Hips
}
for (const anim of doc.getRoot().listAnimations()) for (const sm of anim.listSamplers()) if (!anim.listChannels().some(c => c.getSampler() === sm)) sm.dispose();
await doc.transform(prune({ keepLeaves: true }));
// three's mixer wraps setTime(duration) to frame 0 on a looping action, and applyBb bakes at the Hips key times, so its
// last baked frame used to be the first pose (a pop at the end of every clip). A static guard channel 1/120 s past the
// last key makes clip.duration longer than the baked range, so nothing wraps. applyBb still ends the clip at the last key.
const guard = doc.getRoot().listNodes().find(n => n.getName() === 'mixamorigHeadTop_End');
const buf = doc.getRoot().listBuffers()[0];
for (const anim of doc.getRoot().listAnimations()) {
  const T = Math.max(...anim.listSamplers().map(s => s.getInput().getMax([])[0]));
  const inp = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, T + 1 / 120])).setBuffer(buf);
  const sc = guard.getScale(), out = doc.createAccessor().setType('VEC3').setArray(new Float32Array([...sc, ...sc])).setBuffer(buf);
  const smp = doc.createAnimationSampler().setInput(inp).setOutput(out).setInterpolation('LINEAR');
  anim.addSampler(smp).addChannel(doc.createAnimationChannel().setTargetNode(guard).setTargetPath('scale').setSampler(smp));
}
await io.write(process.argv[3], doc); console.log('channels kept', kept, 'dropped', dropped);
