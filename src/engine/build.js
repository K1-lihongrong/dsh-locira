// locira-mini index builder - descriptor-driven (phase 5).
// Driver only: corpus walking, package/module grouping, index files, meta.
// All language knowledge lives in ../languages/*.json and lib/engine.mjs.
//
// Usage: node build-index.mjs [repoRoot] [outDir] [--text-tiers] [--tier-b]
// Env   : DOC_MAX DECL_CAP IMPORT_CAP TITLE_CAP HEADING_CAP TEXT_TIERS TIER_B
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDescriptors, scanExtensions, descriptorTier } from './descriptors.js';
import * as engine from './parse.js'
import { extractTypedRefs } from './typeref.js';
import { loadInvariantsFile } from './invariants.js';
import { renderContext } from './render.js';
import { loadLedger, updateLedger, saveLedger } from './ledger.js';
import { buildProgress } from './progress.js';
import { README_TEXT } from './readme.js'
import { buildDependencyGraph } from './impact.js'
import { saveGraph } from './graphcache.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.join(HERE, '..', '..');
const PKG_SKILL = path.join(PKG_ROOT, 'skills', 'locira', 'SKILL.md');
const LANGS_DIR = path.join(HERE, 'languages');
const BUILD_INDEX_VERSION = 'v3-dsh-locira';

// 由 buildIndex() 注入的可变配置，避免模块被 import 时产生副作用
let REPO_ROOT = '';
let OUT_DIR = '';
let TEXT_TIERS = false;
let TIER_B = false;

const EXCL_DIRS = new Set(['.git', '.dsh', 'node_modules', 'website', 'snapshots', 'vendor', 'dist', 'build', 'out', 'coverage', '.next', '.locira', '.tmp']);
const MAX_BYTES = 512 * 1024;
const MIN_RE = /\.min\.[A-Za-z0-9]+$/i;
// tier-B fallback only considers text-like files; binary media is never parsed
const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'avif', 'heic',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'wav', 'flac', 'ogg', 'webm', 'mov', 'avi', 'mkv',
  'zip', 'gz', 'tgz', '7z', 'rar', 'xz', 'bz2', 'jar', 'class', 'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'obj', 'a', 'lib', 'pdb', 'wasm', 'pdf', 'psd', 'sketch', 'fig', 'xlsx', 'docx', 'pptx', 'nupkg', 'msi', 'dmg', 'iso', 'icns',
]);

const DOC_MAX = Number(process.env.DOC_MAX || 300);
const DECL_CAP = Number(process.env.DECL_CAP || 200);
const DECL_CAP_MODE = process.env.DECL_CAP_MODE === 'flat' ? 'flat' : 'adaptive';
const IMPORT_CAP = Number(process.env.IMPORT_CAP || 16);
const TITLE_CAP = Number(process.env.TITLE_CAP || 30);
const HEADING_CAP = Number(process.env.HEADING_CAP || 48);
const CALL_CAP = Number(process.env.CALL_CAP || 80);
const CAPS = { docMax: DOC_MAX, declCap: DECL_CAP, declCapMode: DECL_CAP_MODE, importCap: IMPORT_CAP, titleCap: TITLE_CAP, headingCap: HEADING_CAP, callCap: CALL_CAP };

const log = (...a) => { if (!LOG_QUIET) console.error('[build]', ...a); };

function squash(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}
function dirOf(rel) {
  const k = rel.lastIndexOf('/');
  return k === -1 ? '' : rel.slice(0, k);
}
function baseOf(rel) {
  const k = rel.lastIndexOf('/');
  return k === -1 ? rel : rel.slice(k + 1);
}
function isTestPath(rel) {
  const base = baseOf(rel);
  if (/\.(test|spec|bench|e2e)\.[A-Za-z0-9]+$/.test(base)) return true;
  if (/(^|\/)__tests__(\/|$)/.test(rel)) return true;
  if (/(^|\/)__mocks__(\/|$)/.test(rel)) return true;
  if (/(^|\/)[Tt]ests?\//.test(rel)) return true;
  if (/^(test_.*|.*_test)\.[A-Za-z0-9]+$/.test(base)) return true;
  return false;
}
function looksTextual(abs, size) {
  return fsp
    .readFile(abs)
    .then((buf) => {
      const head = buf.subarray(0, Math.min(buf.length, 512));
      if (head.includes(0)) return false;
      let ctrl = 0;
      for (const b of head) if (b < 9 || (b > 13 && b < 32)) ctrl++;
      return ctrl / Math.max(1, head.length) < 0.02;
    })
    .catch(() => false);
}

// 模块级可变状态：由 buildIndex() 注入，避免 import 时产生副作用与顶层 await
let ds
let extSet
let descriptorVersion = '0.0.0'
let LOG_QUIET = true
const tierOfLang = (lang) => {
  const d = ds.byExt.get(lang);
  if (!d) return 'b';
  return descriptorTier(d);
};
const tierOfDesc = (d) => descriptorTier(d);

// ---------- scan ----------
async function scan() {
  const files = [];
  const manifests = [];
  const excluded = { filesBySize: 0, filesMinified: 0, dirsPruned: 0, symlinksSkipped: 0, readErrors: 0, suffixFilesSeen: 0, skippedByExtension: 0, tierBFiles: 0 };
  async function walk(dirAbs, rel) {
    let ents;
    try {
      ents = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      excluded.readErrors++;
      return;
    }
    for (const e of ents) {
      const name = e.name;
      const childAbs = path.join(dirAbs, name);
      const childRel = rel ? rel + '/' + name : name;
      if (e.isSymbolicLink()) {
        excluded.symlinksSkipped++;
        continue;
      }
      if (e.isDirectory()) {
        if (EXCL_DIRS.has(name)) {
          excluded.dirsPruned++;
          continue;
        }
        await walk(childAbs, childRel);
        continue;
      }
      if (!e.isFile()) continue;
      if (name === 'Cargo.toml') manifests.push({ rel: childRel, abs: childAbs, kind: 'cargo' });
      else if (name === 'go.mod') manifests.push({ rel: childRel, abs: childAbs, kind: 'go' });
      const ext = path.extname(name).toLowerCase().slice(1);
      const known = extSet.has(ext);
      if (!known && !TIER_B) {
        excluded.skippedByExtension++;
        continue;
      }
      if (!known && (BINARY_EXTS.has(ext) || !ext || MIN_RE.test(name))) {
        excluded.skippedByExtension++;
        continue;
      }
      excluded.suffixFilesSeen++;
      if (MIN_RE.test(name)) {
        excluded.filesMinified++;
        continue;
      }
      let st;
      try {
        st = await fsp.stat(childAbs);
      } catch {
        excluded.readErrors++;
        continue;
      }
      if (st.size > MAX_BYTES) {
        excluded.filesBySize++;
        continue;
      }
      if (!known) {
        const textual = await looksTextual(childAbs, st.size);
        if (!textual || st.size < 16) {
          excluded.skippedByExtension++;
          continue;
        }
        excluded.tierBFiles++;
      }
      files.push({ rel: childRel, abs: childAbs, lang: ext, bytes: st.size, mtimeMs: st.mtimeMs, tierB: !known });
    }
  }
  await walk(REPO_ROOT, '');
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, excluded, manifests };
}

// ---------- repo-wide byte measurement (budget denominator) ----------
async function measureRepo() {
  const acc = { totalBytes: 0, totalFiles: 0, suffixBytes: 0, suffixFiles: 0 };
  async function walk(dirAbs) {
    let ents;
    try {
      ents = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const childAbs = path.join(dirAbs, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (EXCL_DIRS.has(e.name)) continue;
        if (path.resolve(childAbs) === OUT_DIR) continue;
        await walk(childAbs);
      } else if (e.isFile()) {
        let st;
        try {
          st = await fsp.stat(childAbs);
        } catch {
          continue;
        }
        acc.totalBytes += st.size;
        acc.totalFiles++;
        const ext = path.extname(e.name).toLowerCase().slice(1);
        if (extSet.has(ext)) {
          acc.suffixBytes += st.size;
          acc.suffixFiles++;
        }
      }
    }
  }
  await walk(REPO_ROOT);
  return acc;
}

// ---------- per-file ----------
/** 去 JSONC 注释与尾逗号（tsconfig 常见写法）；字符串内的 // 不误删。 */
function stripJsonc(text) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 1; continue; }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

/** package.json 的 exports/main 压平成 { 子路径: 目标文件 }（只保留字符串值，上限 40 条）。 */
function flattenExports(j) {
  const out = {}
  const put = (k, v) => { if (typeof v === 'string' && k.startsWith('.')) out[k] = v }
  const pickCond = (obj) => {
    if (!obj || typeof obj !== 'object') return null
    for (const cond of ['types', 'import', 'default', 'require']) if (typeof obj[cond] === 'string') return obj[cond]
    return null
  }
  const ex = j && j.exports
  if (ex && typeof ex === 'object') {
    const keys = Object.keys(ex)
    const subpaths = keys.some((k) => k.startsWith('.'))
    if (subpaths) {
      for (const [k, v] of Object.entries(ex)) {
        if (typeof v === 'string') put(k, v)
        else { const t = pickCond(v); if (t) put(k, t) }
      }
    } else {
      const t = pickCond(ex)
      if (t) put('.', t)
    }
  }
  if (!out['.'] && j && typeof j.main === 'string') out['.'] = j.main
  const capped = {}
  for (const k of Object.keys(out).slice(0, 40)) capped[k] = out[k]
  return capped
}

/** go.mod：取 module 路径（导入按该前缀映射到模块根）。 */
function parseGoModule(text) {
  const m = String(text || '').match(/^\s*module\s+(?:"([^"]+)"|(\S+))/m)
  return { name: m ? (m[1] || m[2] || '').trim() : '' }
}

function parseCargoManifest(text) {
  let inPackage = false;
  let name = '';
  let description = '';
  for (const raw of text.split('\n')) {
    const L = raw.trim();
    if (L.startsWith('[')) {
      inPackage = /^\[package\]/.test(L);
      continue;
    }
    if (!inPackage) continue;
    const m = L.match(/^(name|description)\s*=\s*"((?:[^"\\]|\\.)*)"/);
    if (!m) continue;
    if (m[1] === 'name') name = m[2];
    else description = m[2];
  }
  return { name, description };
}

/** 由路径推导 pkg 与 module（与 parseAll 原逻辑一致，供增量复用修正）。 */
function moduleOf(rel, pkgSet) {
  const dir = dirOf(rel);
  let pkg = null;
  let d = dir;
  for (;;) {
    if (pkgSet.has(d)) {
      pkg = d;
      break;
    }
    if (d === '') break;
    const k = d.lastIndexOf('/');
    d = k === -1 ? '' : d.slice(0, k);
  }
  let modId;
  if (pkg !== null && pkg !== '') modId = pkg.replace(/^(packages|apps|python|native|benchmarks|scripts)\//, '');
  else {
    const seg = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '';
    modId = seg || 'root';
  }
  return { pkg: pkg === null ? '' : pkg, module: modId };
}

/**
 * 读取上一次构建的 entries + manifest（增量刷新用）；缺失返回 null。
 * 首选 local/entries.jsonl 的完整解析结果（v0.38 起 files.jsonl 只存文件级信息，
 * 增量复用需要 decls/doc/imports 这些解析产物）；缺它时退回旧布局并按 path 合并
 * symbols.jsonl，保证升级过程可无损过渡。
 */
async function loadPreviousState(outDir, currentDescriptorVersion) {
  const manifestPath = path.join(outDir, 'local', 'manifest.json');
  try {
    const mraw = await fsp.readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(mraw);
    // 解析器/缓存字段/语言描述符变了就必须全量重建，否则会复用旧条目。
    if (manifest.schemaVersion !== CACHE_SCHEMA_VERSION) return null;
    if (String(manifest.descriptorVersion || '') !== String(currentDescriptorVersion || '')) return null;
    const entries = new Map();
    const collect = (text) => {
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          const o = JSON.parse(t);
          if (o && typeof o.path === 'string') entries.set(o.path, o);
        } catch {
          /* ignore corrupt line */
        }
      }
    };
    let full = null;
    try {
      full = await fsp.readFile(path.join(outDir, 'local', 'entries.jsonl'), 'utf8');
    } catch {
      full = null;
    }
    if (full) {
      collect(full);
      return { entries, manifest };
    }
    // 旧布局：files.jsonl（可能内联 decls）+ symbols.jsonl 合并
    const raw = await fsp.readFile(path.join(outDir, 'files.jsonl'), 'utf8');
    collect(raw);
    try {
      const rawSymbols = await fsp.readFile(path.join(outDir, 'symbols.jsonl'), 'utf8');
      const declsByPath = new Map();
      for (const line of rawSymbols.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          const o = JSON.parse(t);
          if (!o || typeof o.path !== 'string' || typeof o.name !== 'string') continue;
          const decl = { name: o.name, kind: o.kind, line: o.line, end: o.end, exported: o.exported === true };
          const list = declsByPath.get(o.path);
          if (list) list.push(decl);
          else declsByPath.set(o.path, [decl]);
        } catch {
          /* ignore corrupt line */
        }
      }
      for (const e of entries.values()) {
        if (!Array.isArray(e.decls)) e.decls = [];
        const derived = declsByPath.get(e.path);
        if (derived) e.decls = derived;
        e.exports = e.decls.filter((d) => d && d.exported).map((d) => ({ name: d.name, kind: d.kind, line: d.line, end: d.end }));
        if (!Array.isArray(e.imports)) e.imports = [];
        if (!Array.isArray(e.testTitles)) e.testTitles = [];
        if (typeof e.doc !== 'string') e.doc = null;
      }
    } catch {
      /* 连 symbols 也没有：保持 entries 原样，缺 decls 的条目由 parse 重算会在下次全量修复 */
    }
    return { entries, manifest };
  } catch {
    return null;
  }
}

// 增量缓存格式版本：解析产物/字段变化（如新增 gen 标记）时 +1，旧缓存直接作废强制全量。
const CACHE_SCHEMA_VERSION = 9;

// ---------- 生成物识别（派生护栏，不需要人工批准） ----------
const GEN_SEGMENTS = new Set(['dist', 'generated', '__generated__', 'third_party', 'third-party', 'vendor', 'coverage', '.next', '.nuxt', '.output', '.svelte-kit']);
/** 路径命中生成目录（只认明确的生成目录；bin/、build/ 这类常放源码的不算）。 */
function isGeneratedPath(rel) {
  const parts = String(rel).replace(/\\/g, '/').split('/');
  return parts.some((p) => GEN_SEGMENTS.has(p));
}
/** 文件头 12 行里的生成标记（@generated / DO NOT EDIT / Code generated by）。 */
const GEN_HEADER = /(?:^|\n)\s{0,3}(?:(?:\/\/|\/\*|\*|#|<!--)\s*)?(?:@generated|do not edit|don't edit|code generated by|auto-?generated|generated by the|generated by a )/i;

async function parseAll(files, pkgSet) {
  const entries = new Array(files.length);
  const stats = { parseErrors: 0, totalSourceBytes: 0 };
  let next = 0;
  const resolve = (name) => ds.byName.get(name);
  const workers = Array.from({ length: Math.min(48, files.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= files.length) return;
      const f = files[i];
      let text;
      try {
        const buf = await fsp.readFile(f.abs);
        text = buf.toString('utf8');
      } catch {
        stats.parseErrors++;
        entries[i] = null;
        continue;
      }
      stats.totalSourceBytes += f.bytes;
      const generated = isGeneratedPath(f.rel) || GEN_HEADER.test(text.slice(0, 1200));
      if (text.includes('\r\n')) text = text.replace(/\r\n/g, '\n');
      const dir = dirOf(f.rel);
      const { pkg, module: modId } = moduleOf(f.rel, pkgSet);
      const desc = ds.byExt.get(f.lang);
      const tier = desc ? tierOfDesc(desc) : 'b';
      const entry = {
        path: f.rel,
        pkg,
        module: modId,
        dir,
        lang: f.lang,
        bytes: f.bytes,
        lines: 0,
        doc: null,
        exports: [],
        imports: [],
        decls: [],
        testTitles: [],
        isTest: isTestPath(f.rel),
        isDoc: false,
      };
      if (generated) entry.gen = true;
      if (tier === 'b') entry.lang_tier = 'b';
      try {
        if (desc) engine.parseWithDescriptor(entry, text, desc, CAPS, { resolve });
        else engine.parseHeuristic(entry, text, CAPS);
        // 调用点：语言无关词法提取，再减去本文件自己的声明名（避免把定义当调用）。
        try {
          const declNames = new Set((entry.decls || []).map((d) => d && d.name).filter(Boolean))
          entry.calls = engine.extractCallNames(text, CALL_CAP).filter((n) => !declNames.has(n))
        } catch {
          entry.calls = []
        }
        // 接收者类型（v0.40）：给 obj.method() 做类型消歧；认不出不猜。
        try {
          const typed = extractTypedRefs(text, { varCap: CALL_CAP, callCap: CALL_CAP })
          if (Object.keys(typed.vars).length) entry.tvars = typed.vars
          if (typed.calls.length) entry.tcalls = typed.calls
          if (typed.ret && Object.keys(typed.ret).length) entry.fret = typed.ret
          if (typed.vcalls && typed.vcalls.length) entry.vcalls = typed.vcalls
        } catch {
          /* 类型提取失败不影响调用名提取 */
        }
        if (baseOf(f.rel) === 'package.json') {
          try {
            const j = JSON.parse(text);
            const bits = [];
            if (j.name) bits.push('package ' + j.name);
            if (j.description) bits.push(String(j.description));
            if (bits.length) entry.doc = squash(bits.join(' - ')).slice(0, DOC_MAX);
            entry.pkgDoc = { name: j.name || '', description: j.description || '', map: flattenExports(j) };
          } catch {
            /* ignore */
          }
        }
      } catch {
        stats.parseErrors++;
      }
      entries[i] = entry;
    }
  });
  await Promise.all(workers);
  return { entries: entries.filter((e) => e !== null), stats };
}

// ---------- modules ----------
function buildModules(entries, pkgMeta, fileModule, cargoMeta) {
  const byMod = new Map();
  for (const e of entries) {
    let m = byMod.get(e.module);
    if (!m) {
      m = { id: e.module, pkg: e.pkg, dirs: new Set(), files: [] };
      byMod.set(e.module, m);
    }
    m.dirs.add(e.dir);
    m.files.push(e);
  }
  const ENTRY_CANDIDATES = [
    'src/index.ts', 'src/index.tsx', 'index.ts', 'index.tsx',
    'src/main.ts', 'src/main.tsx', 'main.ts',
    'src/lib.rs', 'src/main.rs', 'lib.rs', 'main.rs',
    'src/main.go', 'main.go', 'cmd/main.go',
    'src/index.js', 'index.js', 'src/main.js', 'src/main.mjs', 'main.js', 'main.mjs',
    '__init__.py', 'main.py',
    'src/App.vue',
    'README.md',
  ];
  const modules = [];
  for (const [id, m] of [...byMod.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const pkgDir = m.pkg;
    const dirs = [...m.dirs].sort();
    const mainDir = dirs.slice().sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0] || '';
    const baseDir = pkgDir || mainDir;
    let entry = '';
    for (const c of ENTRY_CANDIDATES) {
      const cand = baseDir ? baseDir + '/' + c : c;
      if (fileModule.get(cand) === id) {
        entry = c;
        break;
      }
    }
    let pm = pkgDir !== '' ? pkgMeta.get(pkgDir) || null : id === 'root' ? pkgMeta.get('') || null : null;
    if (!pm && baseDir) pm = cargoMeta.get(baseDir) || null;
    const entryPath = entry ? (baseDir ? baseDir + '/' + entry : entry) : '';
    const rank = (e) => {
      if (entryPath && e.path === entryPath) return 0;
      const b = baseOf(e.path);
      if (b.startsWith('index.')) return 1;
      if (e.isTest) return 3;
      return 2;
    };
    const sorted = [...m.files].sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : 1));
    const names = [];
    const seen = new Set();
    for (const e of sorted) {
      if (e.isTest) continue;
      for (const x of e.exports) {
        if (seen.has(x.name)) continue;
        seen.add(x.name);
        names.push(x.name);
        if (names.length >= 12) break;
      }
      if (names.length >= 12) break;
    }
    const briefParts = [];
    if (pm && pm.name) briefParts.push(pm.name);
    briefParts.push(pkgDir || baseDir || id);
    briefParts.push(dirs.length > 1 ? dirs.length + ' dirs' : mainDir);
    briefParts.push(m.files.length + ' files');
    if (names.length) briefParts.push('exports: ' + names.slice(0, 6).join(', '));
    let brief = briefParts.filter(Boolean).join(' - ');
    if (pm && pm.description) brief += ' - ' + squash(pm.description).slice(0, 120);
    modules.push({ id, pkg: pkgDir, dirs: dirs.slice(0, 8), files: m.files.length, topExports: names, entry, brief });
  }
  return modules;
}


export async function buildIndex(options = {}) {
  REPO_ROOT = path.resolve(options.repoRoot || process.cwd());
  OUT_DIR = path.resolve(options.outDir || path.join(REPO_ROOT, '.locira'));
  TEXT_TIERS = options.textTiers ?? (process.env.TEXT_TIERS === '1');
  TIER_B = options.tierB ?? (process.env.TIER_B === '1');
  const quiet = options.quiet ?? true;
  const writeSkill = options.writeSkill ?? true;
  LOG_QUIET = quiet;
  const t0 = Date.now();

  ds = await loadDescriptors(LANGS_DIR);
  const descVersion = ds.manifest.version || '0.0.0';
  const descFiles = ds.list.map((d) => JSON.stringify(d)).join('\n');
  descriptorVersion = descVersion + '+' + crypto.createHash('sha256').update(descFiles).digest('hex').slice(0, 8);
  extSet = scanExtensions(ds, { textTiers: TEXT_TIERS });
  log('descriptors:', ds.list.length, 'exts:', extSet.size, 'version:', descriptorVersion);

log('measuring repo', REPO_ROOT);
const repoStats = await measureRepo();
log('repo total bytes:', repoStats.totalBytes, 'suffix bytes:', repoStats.suffixBytes);
log('scanning');
const { files, excluded, manifests } = await scan();
files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
log('candidates:', files.length, 'skippedByExtension:', excluded.skippedByExtension, 'dirsPruned:', excluded.dirsPruned, 'tierB:', excluded.tierBFiles);

const pkgSet = new Set(['']);
for (const f of files) {
  if (baseOf(f.rel) === 'package.json') pkgSet.add(dirOf(f.rel));
}
const cargoMeta = new Map();
const goMeta = new Map();
for (const mf of manifests) {
  try {
    const mt = await fsp.readFile(mf.abs, 'utf8');
    if (mf.kind === 'go') {
      const info = parseGoModule(mt);
      if (info.name) goMeta.set(dirOf(mf.rel), info);
    } else {
      const info = parseCargoManifest(mt);
      if (info.name || info.description) cargoMeta.set(dirOf(mf.rel), info);
    }
  } catch {
    /* ignore unreadable manifest */
  }
}
log('package dirs:', pkgSet.size, 'cargo manifests:', cargoMeta.size, 'go modules:', goMeta.size);

// 增量：复用未变更文件的条目，只重解析变更/新增文件
const prev = options.incremental ? await loadPreviousState(OUT_DIR, descriptorVersion) : null;
const reusedEntries = [];
const toParse = [];
let deletedCount = 0;
if (prev) {
  const nextPaths = new Set(files.map((f) => f.rel));
  for (const f of files) {
    const m = prev.manifest?.files?.[f.rel];
    const e = prev.entries.get(f.rel);
    if (m && e && m.size === f.bytes && m.mtimeMs === Math.round(f.mtimeMs)) reusedEntries.push(e);
    else toParse.push(f);
  }
  for (const p of prev.entries.keys()) if (!nextPaths.has(p)) deletedCount++;
} else {
  toParse.push(...files);
}
const { entries: parsedEntries, stats } = await parseAll(toParse, pkgSet);
const entries = [...reusedEntries, ...parsedEntries];
entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
// 模块归属每次重算，避免 package.json 变化后复用条目残留旧归属
for (const e of entries) {
  const { pkg, module: mod } = moduleOf(e.path, pkgSet);
  e.pkg = pkg;
  e.module = mod;
}
stats.totalSourceBytes = files.reduce((a, f) => a + f.bytes, 0);
const incrementalStats = {
  enabled: Boolean(prev),
  scanned: files.length,
  reused: reusedEntries.length,
  parsed: parsedEntries.length,
  deleted: deletedCount,
  prevFiles: prev ? prev.entries.size : 0,
};
log('parsed:', entries.length, 'reused:', incrementalStats.reused, 'parsedNew:', incrementalStats.parsed, 'deleted:', incrementalStats.deleted, 'errors:', stats.parseErrors);

// 包名 → 目录映射（依赖解析用）：npm（package.json name）/ Cargo 包名 / Go module 路径。
// 同一包名可能出现在多个嵌套仓库（多仓工作区），保留全部条目；解析器只在唯一目标时连边。
const packageMap = Object.create(null);
const addPackage = (name, dir, kind, map) => {
  const key = String(name || '').trim();
  if (!key || (!dir && dir !== '')) return;
  const list = packageMap[key] || (packageMap[key] = []);
  const existing = list.find((x) => x.dir === dir && x.kind === kind);
  if (existing) { if (map && Object.keys(map).length) existing.map = map; return }
  const entry = { dir, kind };
  if (map && Object.keys(map).length) entry.map = map;
  list.push(entry);
};
for (const e of entries) {
  if (baseOf(e.path) === 'package.json' && e.pkgDoc && e.pkgDoc.name) addPackage(e.pkgDoc.name, e.dir, 'npm', e.pkgDoc.map);
}
for (const [dir, info] of cargoMeta) addPackage(info.name, dir, 'cargo');
for (const [dir, info] of goMeta) addPackage(info.name, dir, 'go');
const packages = Object.create(null);
for (const name of Object.keys(packageMap).sort()) {
  packages[name] = packageMap[name].slice().sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : a.kind < b.kind ? -1 : 1));
}

// tsconfig/jsconfig paths 别名（@/x、~/* 等）：按配置文件目录作用域保存。
const tsconfigs = [];
for (const e of entries) {
  const base = baseOf(e.path);
  if (base !== 'tsconfig.json' && base !== 'jsconfig.json') continue;
  try {
    const raw = await fsp.readFile(path.join(REPO_ROOT, e.path), 'utf8');
    const j = JSON.parse(stripJsonc(raw));
    const co = (j && j.compilerOptions) || {};
    const paths = [];
    if (co.paths && typeof co.paths === 'object') {
      for (const [pattern, targets] of Object.entries(co.paths)) {
        if (!Array.isArray(targets) || targets.length === 0) continue;
        const clean = targets.filter((t) => typeof t === 'string').slice(0, 3);
        if (!clean.length) continue;
        paths.push({ pattern: String(pattern), targets: clean });
        if (paths.length >= 50) break;
      }
    }
    if (paths.length) tsconfigs.push({ dir: e.dir, baseUrl: typeof co.baseUrl === 'string' ? co.baseUrl : '.', paths });
  } catch {
    /* 解析失败：忽略该配置 */
  }
}
tsconfigs.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
const tsconfigDigest = crypto.createHash('sha256').update(JSON.stringify(tsconfigs)).digest('hex').slice(0, 16);

const pkgMeta = new Map();
for (const e of entries) if (e.pkgDoc) pkgMeta.set(e.dir, e.pkgDoc);
const fileModule = new Map(entries.map((e) => [e.path, e.module]));
const modules = buildModules(entries, pkgMeta, fileModule, cargoMeta);

let commit = '';
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
} catch {
  commit = '';
}

// V0/V1 渲染（确定性，不含时间戳）；invariants 存在时并入
const invariants = await loadInvariantsFile(OUT_DIR);
const ctxRendered = renderContext({
  meta: { repo: path.basename(REPO_ROOT), commit, descriptorVersion },
  modules,
  rules: invariants.rules,
});

// 账本与一页交接（投影层，确定性）
const prevLedger = await loadLedger(OUT_DIR);
const ledgerUpdate = updateLedger(prevLedger.rows, entries, { commit });
const progressRendered = await buildProgress({
  indexDir: OUT_DIR,
  meta: { commit, descriptorVersion, fileCount: entries.length },
  modules,
  invariants,
  ledgerRows: ledgerUpdate.rows,
});

// files.jsonl：只留「文件级」信息。声明/导出移入 symbols.jsonl（检索时合并），
// 文档类文件只留骨架（path/lang/bytes/lines）——文档里的标题/键仍在 symbols.jsonl 里参与检索。
const fileLines = entries.map((e) => {
  const row = {
    path: e.path, pkg: e.pkg, module: e.module, dir: e.dir, lang: e.lang, bytes: e.bytes, lines: e.lines,
    isTest: e.isTest, isDoc: e.isDoc,
  };
  if (!e.isDoc) {
    row.doc = e.doc
    row.imports = e.imports
    row.testTitles = e.testTitles
    if (Array.isArray(e.calls) && e.calls.length) row.calls = e.calls
    if (e.tvars && Object.keys(e.tvars).length) row.tvars = e.tvars
    if (Array.isArray(e.tcalls) && e.tcalls.length) row.tcalls = e.tcalls
    if (e.fret && Object.keys(e.fret).length) row.fret = e.fret
    if (Array.isArray(e.vcalls) && e.vcalls.length) row.vcalls = e.vcalls
  }
  if (e.lang_tier) row.lang_tier = e.lang_tier;
  if (e.gen) row.gen = true;
  return JSON.stringify(row);
});
const filesJsonl = fileLines.join('\n') + '\n';
const filesJsonlDigest = crypto.createHash('sha256').update(filesJsonl, 'utf8').digest('hex').slice(0, 16);
const filesJsonlBytes = Buffer.byteLength(filesJsonl, 'utf8');

// 依赖图默认按需构建（--with-graph 才在 build 时算）：init/refresh 不必为不用的图付 3–4s。
const wantGraph = options.graph === true;
let graph = null;
const graphByType = {};
if (wantGraph) {
  graph = buildDependencyGraph(entries, ds, packages, { includeCalls: true, callMode: 'strong', aliases: tsconfigs, sameType: true });
  if (graph.edgeTypes) for (const type of graph.edgeTypes.values()) graphByType[type] = (graphByType[type] || 0) + 1;
}

// symbols.jsonl：所有声明（含文本层的 heading/key/section 与 tier-b suspected）。
// 它是检索的符号表来源；文件级信息在 files.jsonl，两者按 path 合并。
const symLines = [];
for (const e of entries) {
  for (const d of e.decls) {
    symLines.push(JSON.stringify({ name: d.name, kind: d.kind, path: e.path, line: d.line, end: d.end, module: e.module, exported: d.exported }));
  }
}
const symbolsJsonl = symLines.join('\n') + (symLines.length ? '\n' : '');
const symbolsBytes = Buffer.byteLength(symbolsJsonl, 'utf8');

const modulesJson = JSON.stringify({ modules, meta: { moduleCount: modules.length } });
const modulesBytes = Buffer.byteLength(modulesJson, 'utf8');

const langCounts = {};
for (const e of entries) langCounts[e.lang] = (langCounts[e.lang] || 0) + 1;
const langCountsSorted = Object.fromEntries(Object.entries(langCounts).sort((a, b) => b[1] - a[1]));
const declsByLang = {};
for (const e of entries) declsByLang[e.lang] = (declsByLang[e.lang] || 0) + e.decls.length;

// language tiers actually present in this repo
const tiers = { a: new Set(), b: new Set(), c: new Set() };
const langTierByExt = {};
for (const lang of Object.keys(langCounts)) {
  const desc = ds.byExt.get(lang);
  const tier = desc ? tierOfDesc(desc) : 'b';
  langTierByExt[lang] = tier;
  tiers[tier].add(desc ? desc.name : lang);
}
const langTiers = { a: [...tiers.a].sort(), b: [...tiers.b].sort(), c: [...tiers.c].sort() };
const containerLangs = ds.list.filter((d) => d.kind === 'container').map((d) => d.name).filter((n) => entries.some((e) => ds.byExt.get(e.lang)?.name === n));

const repoSourceTokens = repoStats.suffixBytes / 3.5;
const filesJsonlTokens = Math.round(filesJsonlBytes / 3.5);
const skeletonBytes = entries.reduce((acc, e) => {
  const row = { path: e.path, pkg: e.pkg, module: e.module, dir: e.dir, lang: e.lang, bytes: e.bytes, lines: e.lines, doc: null, exports: [], imports: [], decls: [], testTitles: [], isTest: e.isTest, isDoc: e.isDoc };
  if (e.lang_tier) row.lang_tier = e.lang_tier;
  if (e.gen) row.gen = true;
  return acc + Buffer.byteLength(JSON.stringify(row), 'utf8') + 1;
}, 0);


const meta = {
  builder: 'dsh-Locira/src/engine/build.js ' + BUILD_INDEX_VERSION,
  repo: path.basename(REPO_ROOT),
  repoRoot: REPO_ROOT,
  commit,
  descriptorVersion,
  contextDigest: ctxRendered.digest,
  filesJsonlDigest,
  progressDigest: progressRendered.digest,
  invariants: { file: '../invariants.json', exists: invariants.exists, rules: invariants.rules.length, warnings: invariants.warnings.length },
  fileCount: entries.length,
  packageCount: Object.keys(packages).length,
  tsconfigs,
  tsconfigDigest,
  ...(graph
    ? {
        graph: {
          schemaVersion: 2,
          filesDigest: filesJsonlDigest + ':' + tsconfigDigest,
          edges: graph.edgeTypes ? graph.edgeTypes.size : graph.edges,
          unresolved: graph.unresolved,
          byType: graphByType,
          stats: graph.stats,
        },
      }
    : {}),
  packages,
  generatedFileCount: entries.filter((e) => e.gen).length,
  symbolCount: symLines.length,
  moduleCount: modules.length,
  indexBytes: 0,
  estIndexTokens: 0,
  langCounts: langCountsSorted,
  declsByLang,
  langTiers,
  langTierByExt,
  containers: containerLangs,
  scanPolicy: { textTiers: TEXT_TIERS, tierB: TIER_B, descriptorCount: ds.list.length, scannedExtensions: extSet.size },
  parsers: { engine: 'lib/engine.mjs (generic; zero language names)', descriptors: 'languages/*.json', tierB: 'heuristic (suspected declarations)' },
  scanned: {
    candidateFiles: files.length,
    suffixFilesSeen: excluded.suffixFilesSeen,
    tierBFiles: excluded.tierBFiles,
    sourceBytesIndexed: stats.totalSourceBytes,
    repoTotalBytes: repoStats.totalBytes,
    repoTotalFiles: repoStats.totalFiles,
    repoSuffixBytes: repoStats.suffixBytes,
    repoSuffixFiles: repoStats.suffixFiles,
  },
  // 注意：dirsPruned 这类随产物存在与否变化的诊断计数只进 summary，不进 meta（否则破坏零 diff）。
  excluded: {
    total: excluded.filesBySize + excluded.filesMinified + excluded.readErrors + excluded.symlinksSkipped,
    filesBySize: excluded.filesBySize,
    filesMinified: excluded.filesMinified,
    readErrors: excluded.readErrors,
    symlinksSkipped: excluded.symlinksSkipped,
    skippedByExtension: excluded.skippedByExtension,
    prunedDirNames: [...EXCL_DIRS],
    maxFileBytes: MAX_BYTES,
    note: 'total counts indexed-suffix files dropped by the size/minified/read rules; files inside pruned directories are not enumerated. Files whose extension is outside the scan set are counted in skippedByExtension.',
  },
  artifacts: { 'files.jsonl': filesJsonlBytes, 'symbols.jsonl': symbolsBytes, 'modules.json': modulesBytes, 'meta.json': 0 },
  caps: { docChars: DOC_MAX, declsPerFile: DECL_CAP, declCapMode: DECL_CAP_MODE, declCapRule: DECL_CAP_MODE === 'flat' ? 'flat DECL_CAP' : 'min(DECL_CAP, max(30, ceil(lines/8)))', importsPerFile: IMPORT_CAP, testTitlesPerFile: TITLE_CAP, headingsPerFile: HEADING_CAP },
  budget: {
    // 可执行口径：files.jsonl 的每文件成本（内容字段）与骨架成本（清空内容后的行结构）。
    // 只保留每文件/骨架口径；比例型 3% 已从产物中删除（见 v0.38 变更）。
    rule: 'files.jsonl <= 1.5KB/file and schema floor <= 400B/file',
    filesJsonlBytes,
    filesJsonlTokens,
    fileCount: entries.length,
    filesJsonlPerFileBytes: Math.round(filesJsonlBytes / Math.max(1, entries.length)),
    schemaFloorBytes: skeletonBytes,
    schemaFloorPerFileBytes: Math.round(skeletonBytes / Math.max(1, entries.length)),
    targets: { filesJsonlPerFileBytes: 1536, schemaFloorPerFileBytes: 400 },
    meetsTargets: {
      filesJsonlPerFile: filesJsonlBytes <= 1536 * entries.length,
      schemaFloorPerFile: skeletonBytes <= 400 * entries.length,
    },
    schemaFloorNote: 'same rows with every content field emptied (doc null, arrays empty): the row-schema overhead alone',
    repoSourceBytes: repoStats.suffixBytes,
    repoSourceTokens: Math.round(repoSourceTokens),
  },
  parseErrors: stats.parseErrors,
};

function serializeMeta(m) {
  return JSON.stringify(m, null, 2) + '\n';
}
for (let pass = 0; pass < 3; pass++) {
  meta.artifacts['meta.json'] = Buffer.byteLength(serializeMeta(meta), 'utf8');
  meta.indexBytes = filesJsonlBytes + symbolsBytes + modulesBytes + meta.artifacts['meta.json'];
  meta.estIndexTokens = Math.round(meta.indexBytes / 3.5);
}
const buildMs = Date.now() - t0;

await fsp.mkdir(OUT_DIR, { recursive: true });
await fsp.mkdir(path.join(OUT_DIR, 'local'), { recursive: true });
// 账本：append-only，记录每次变更（供 show --history / compact）
await saveLedger(OUT_DIR, ledgerUpdate.rows);
if (graph) await saveGraph(OUT_DIR, graph, filesJsonlDigest + ':' + tsconfigDigest);
await fsp.writeFile(path.join(OUT_DIR, 'files.jsonl'), filesJsonl);
await fsp.writeFile(path.join(OUT_DIR, 'symbols.jsonl'), symbolsJsonl);
await fsp.writeFile(path.join(OUT_DIR, 'modules.json'), modulesJson);
await fsp.writeFile(path.join(OUT_DIR, 'meta.json'), serializeMeta(meta));
await fsp.writeFile(path.join(OUT_DIR, 'context.md'), ctxRendered.text);
await fsp.writeFile(path.join(OUT_DIR, 'progress.md'), progressRendered.text);
await fsp.writeFile(path.join(OUT_DIR, 'README.locira.md'), README_TEXT);
// 项目级 Skill：不覆盖用户已改过的版本
let skillInfo = { written: false, path: path.join(REPO_ROOT, '.dsh', 'skills', 'locira', 'SKILL.md') };
if (writeSkill) {
  try {
    await fsp.access(skillInfo.path).then(() => { skillInfo.exists = true }).catch(() => {});
    if (!skillInfo.exists) {
      const src = await fsp.readFile(PKG_SKILL, 'utf8');
      await fsp.mkdir(path.dirname(skillInfo.path), { recursive: true });
      await fsp.writeFile(skillInfo.path, src, 'utf8');
      skillInfo.written = true;
    }
  } catch (err) {
    skillInfo.error = err && err.message ? err.message : String(err);
  }
}
// 本机增量状态（不提交；克隆后首次 refresh 走全量）
const manifest = {
  schemaVersion: CACHE_SCHEMA_VERSION,
  descriptorVersion,
  files: Object.fromEntries(
    files
      .slice()
      .sort((a, b2) => (a.rel < b2.rel ? -1 : a.rel > b2.rel ? 1 : 0))
      .map((f) => [f.rel, { size: f.bytes, mtimeMs: Math.round(f.mtimeMs) }]),
  ),
};
await fsp.writeFile(path.join(OUT_DIR, 'local', 'manifest.json'), JSON.stringify(manifest) + '\n');
// 完整解析结果缓存（本机、不提交）：增量刷新直接复用，files.jsonl 只保留文件级投影。
const entriesCache = entries
  .slice()
  .sort((a, b2) => (a.path < b2.path ? -1 : a.path > b2.path ? 1 : 0))
  .map((e) => JSON.stringify(e))
  .join('\n');
await fsp.writeFile(path.join(OUT_DIR, 'local', 'entries.jsonl'), entriesCache + '\n');

const summary = {
    ok: true,
    files: entries.length,
    symbols: symLines.length,
    modules: modules.length,
    filesJsonlBytes,
    symbolsBytes,
    modulesBytes,
    indexBytes: meta.indexBytes,
    estIndexTokens: meta.estIndexTokens,
    filesJsonlTokens,
    langCounts: langCountsSorted,
    declsByLang,
    langTiers,
    descriptorVersion,
    buildMs,
    contextDigest: ctxRendered.digest,
    filesJsonlDigest,
    progressDigest: progressRendered.digest,
    skill: skillInfo,
    progressTokens: progressRendered.tokens,
    incremental: incrementalStats,
    ledger: { existed: prevLedger.exists, added: ledgerUpdate.added, deleted: ledgerUpdate.deleted, rows: ledgerUpdate.rows.length },
    invariants: { exists: invariants.exists, rules: invariants.rules.length, warnings: invariants.warnings.length },
    excluded,
    parseErrors: stats.parseErrors,
  };
if (!quiet) console.log(JSON.stringify(summary));
return summary;

}

export default buildIndex;
