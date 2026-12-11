// Rest TRS + children of every mixamorig node, for bb_build.py.
import fs from 'fs';
const b = fs.readFileSync(process.argv[2]), L = b.readUInt32LE(12), j = JSON.parse(b.slice(20, 20 + L)), out = {};
j.nodes.forEach(n => { if (/mixamorig/.test(n.name)) out[n.name] = { t: n.translation || [0, 0, 0], r: n.rotation || [0, 0, 0, 1], c: (n.children || []).map(k => j.nodes[k].name) }; });
fs.writeFileSync(process.argv[3], JSON.stringify(out));
