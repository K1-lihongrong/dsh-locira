// Descriptor loader for the generic engine. No language-specific logic here:
// it just reads index/languages/*.json and exposes ext -> descriptor maps.
import fsp from 'node:fs/promises';
import path from 'node:path';

export async function loadDescriptors(dir) {
  const names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  const list = [];
  const byExt = new Map();
  const byName = new Map();
  for (const file of names) {
    const desc = JSON.parse(await fsp.readFile(path.join(dir, file), 'utf8'));
    if (!desc.name) throw new Error('descriptor without name: ' + file);
    if (byName.has(desc.name)) throw new Error('duplicate descriptor name: ' + desc.name);
    desc.__file = file;
    byName.set(desc.name, desc);
    list.push(desc);
    for (const ext of desc.exts || []) {
      if (byExt.has(ext)) throw new Error('extension claimed twice: ' + ext + ' (' + file + ' and ' + byExt.get(ext).__file + ')');
      byExt.set(ext, desc);
    }
  }
  let manifest = {};
  try {
    manifest = JSON.parse(await fsp.readFile(path.join(dir, 'index.json'), 'utf8'));
  } catch {
    manifest = {};
  }
  return { list, byExt, byName, manifest };
}

export function scanExtensions(ds, opts) {
  const exts = new Set();
  for (const d of ds.list) {
    const isText = d.tier === 'c';
    if (d.scan === false) continue;
    if (isText && !(opts && opts.textTiers) && d.scan !== true) continue;
    for (const ext of d.exts || []) exts.add(ext);
  }
  return exts;
}

export function descriptorTier(d) {
  return (d && d.tier) || 'a';
}
