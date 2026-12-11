// Skeleton + clips only (no meshes/textures) for Node-side checks.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS); const doc = await io.read(process.argv[2]);
for (const n of doc.getRoot().listNodes()) { n.setMesh(null); n.setSkin(null); }
for (const m of doc.getRoot().listMeshes()) m.dispose();
for (const t of doc.getRoot().listTextures()) t.dispose();
for (const m of doc.getRoot().listMaterials()) m.dispose();
await doc.transform(prune({ keepLeaves: true }));
await io.write(process.argv[3], doc);
