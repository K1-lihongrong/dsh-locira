import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkEdit, extractImports, normalizeSpec } from '../src/engine/guard.js'
import { createRuntime } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')
const ROOT = path.join(HERE, '..', '.tmp', 'guard-test')
const IDX = path.join(ROOT, '.locira')

const RULE = { id: 'inv_auth_no_pay', kind: 'forbidden_dependency', from: ['src/auth/**'], to: ['src/pay/**'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', exempt: [] }

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(IDX, { recursive: true })
  for (const f of ['files.jsonl', 'modules.json', 'meta.json']) fs.copyFileSync(path.join(FIX, f), path.join(IDX, f))
  fs.writeFileSync(path.join(IDX, 'invariants.json'), JSON.stringify({ version: 1, rules: [RULE] }, null, 2))
}

function makeCtx() {
  const listeners = {}
  const ctx = {
    systemPrompt: { section() {} },
    tools: { register() {} },
    commands: { register() {} },
    on(ev, fn) { (listeners[ev] ||= []).push(fn) },
  }
  return { ctx, listeners }
}

const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: (o) => ({ ...o, id: 'm' }) })
const allow = async () => undefined
const editExec = (added) => ({ name: 'edit', args: { file_path: 'src/auth/session.js', old_string: 'x', new_string: added } })
const target = () => ({ displayPath: path.join(ROOT, 'src/auth/session.js') })

test('extractImports handles JS/TS/Python/Rust shapes', () => {
  const text = [
    "import { charge } from '../pay/client.js'",
    "const x = require('../pay/client')",
    "import '../pay/side-effect'",
    'use crate::pay::client;',
    'from pay import charge',
  ].join('\n')
  const specs = extractImports(text)
  for (const s of ['../pay/client.js', '../pay/client', '../pay/side-effect', 'crate::pay::client', 'pay']) {
    assert.ok(specs.includes(s), 'missing ' + s + ' in ' + JSON.stringify(specs))
  }
})

test('checkEdit: approved+E only; draft/I exempt ignored', () => {
  const added = "import { charge } from '../pay/client.js'"
  const hit = checkEdit({ rules: [RULE], filePath: 'src/auth/session.js', addedText: added })
  assert.ok(hit)
  assert.equal(hit.ruleId, 'inv_auth_no_pay')
  assert.equal(hit.to, 'src/pay/client.js')

  assert.equal(checkEdit({ rules: [{ ...RULE, status: 'draft' }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [{ ...RULE, conf: 'I' }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [{ ...RULE, exempt: ['src/auth/session.js'] }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [RULE], filePath: 'src/other/x.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [RULE], filePath: 'src/auth/session.js', addedText: 'no imports here' }), null)
})

test('normalizeSpec resolves relative only', () => {
  assert.equal(normalizeSpec('src/auth/session.js', '../pay/client.js'), 'src/pay/client.js')
  assert.equal(normalizeSpec('src/auth/session.js', 'react'), 'react')
})

test('runtime deny mode throws before edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  await assert.rejects(() => handler(target(), editExec("import x from '../pay/client.js'"), allow), /违反约束/)
  // 合规编辑放行
  assert.equal(await handler(target(), editExec('const y = 1'), allow), undefined)
})

test('runtime deny mode also guards a new file created by write', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  const target = { displayPath: path.join(ROOT, 'src/auth/brand-new.js') }
  const write = { name: 'write', args: { file_path: 'src/auth/brand-new.js', content: "import { charge } from '../pay/client.js'\n" } }
  await assert.rejects(() => handler(target, write, allow), /违反约束/)
  // 覆盖已有文件时不判（无法区分增删，避免把原有 import 误报成新增）
  fs.mkdirSync(path.join(ROOT, 'src/auth'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/auth/session.js'), 'export const s = 1\n')
  const overwrite = { name: 'write', args: { file_path: 'src/auth/session.js', content: "import { charge } from '../pay/client.js'\n" } }
  assert.equal(await handler({ displayPath: path.join(ROOT, 'src/auth/session.js') }, overwrite, allow), undefined)
})

test('runtime warn mode allows edit but appends one reminder', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b2', guard: { enabled: true, mode: 'warn' }, inject: { nudgeOncePerSession: false } })
  const handler = listeners['fs/edit-intent'][0]
  await handler(target(), editExec("import x from '../pay/client.js'"), allow)
  const post = listeners['tools/post-execute'][0]
  const d1 = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  const texts = (d1.additionalContexts || []).map((m) => m.content[0].text)
  assert.ok(texts.some((t) => t.includes('违反约束')))
  // 下一次普通 edit 不再提醒
  const d2 = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  assert.equal((d2.additionalContexts || []).length, 0)
})

test('runtime block mode marks the edit result as failed with feedback', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b2', guard: { enabled: true, mode: 'block' }, inject: { nudgeOncePerSession: false } })
  await listeners['fs/edit-intent'][0](target(), editExec("import x from '../pay/client.js'"), allow)
  const post = listeners['tools/post-execute'][0]
  const d = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  assert.equal(d.kind, 'block')
  assert.ok(d.feedback[0].text.includes('违反约束'))
})

test('guard disabled: listener exists but allows the edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: false } })
  assert.equal(typeof listeners['fs/edit-intent'][0], 'function')
  const out = await listeners['fs/edit-intent'][0](target(), editExec("import x from '../pay/client.js'"), allow)
  assert.equal(out, undefined)
})

test('fail-open: missing new_string allows the edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  assert.equal(await handler(target(), { name: 'edit', args: {} }, allow), undefined)
})
// ---------------------------------------------------------------- C5 v2（0.31.0）
import { extractImportsFor, resolveSpec, descriptorFor } from '../src/engine/guard.js'
import { loadDescriptors } from '../src/engine/descriptors.js'

const DS = await loadDescriptors(path.join(HERE, '..', 'src', 'engine', 'languages'))
const RULE_RUST = { ...RULE, from: ['src/auth/**'], to: ['src/pay/**'] }

test('C5 v2: 描述符提取器补上通用正则漏掉的写法（Go import 块）', () => {
  const text = 'import (\n\t"fmt"\n\t"os"\n)'
  assert.deepEqual(extractImports(text), [], '通用正则确实抓不到 import 块')
  const got = extractImportsFor('cmd/tool/main.go', text, DS)
  assert.ok(got.includes('fmt') && got.includes('os'), JSON.stringify(got))
})

test('C5 v2: 并集不丢召回（裸 import 只靠正则，动态 import 只靠描述符）', () => {
  const text = ["import './side-effect'", "const m = await import('./lazy.js')"].join('\n')
  assert.deepEqual(extractImports(text), ['./side-effect'])
  const got = extractImportsFor('src/a.js', text, DS)
  assert.ok(got.includes('./side-effect'), '正则独有的必须保留')
  assert.ok(got.includes('./lazy.js'), '描述符独有的必须补上')
})

test('C5 v2: 未登记扩展名退回通用正则（不抛错）', () => {
  assert.equal(descriptorFor('notes.unknownext', DS), null)
  assert.deepEqual(extractImportsFor('notes.unknownext', "const y = require('./y')", DS), ['./y'])
})

test('C5 v2: 描述符声明的路径解析（crate:: / super:: / self::）', () => {
  const rs = DS.byExt.get('rs')
  const files = new Set(['Cargo.toml', 'src-tauri/Cargo.toml', 'src/auth/session.rs', 'src-tauri/src/backup.rs'])
  // crate:: = crate 根（Cargo.toml 所在目录）+ src/；super:: = 父模块 = 该文件所在目录；self:: = 本目录
  assert.equal(resolveSpec('src/auth/session.rs', 'crate::pay::client', rs, files), 'src/pay/client')
  assert.equal(resolveSpec('src-tauri/src/backup.rs', 'crate::config', rs, files), 'src-tauri/src/config')
  assert.equal(resolveSpec('src/auth/session.rs', 'super::pay::client', rs, files), 'src/auth/pay/client')
  assert.equal(resolveSpec('src/auth/session.rs', 'self::util', rs, files), 'src/auth/util')
  // 找不到 Cargo.toml → 不猜（返回 null，而不是指到 src/ 下）
  assert.equal(resolveSpec('src/auth/session.rs', 'crate::pay', rs, new Set(['src/auth/session.rs'])), null)
  // 外部 crate 不猜成仓库路径
  assert.equal(resolveSpec('src/auth/session.rs', 'serde::Deserialize', rs, files), 'serde::Deserialize')
  // 没有 resolve 声明的语言沿用相对路径规则
  assert.equal(resolveSpec('src/auth/session.js', '../pay/client.js', DS.byExt.get('js')), 'src/pay/client.js')
})

test('C5 v2: 多级父级不猜（返回 null，守卫跳过而不是误判）', () => {
  const rs = DS.byExt.get('rs')
  assert.equal(resolveSpec('src/a/b/x.rs', 'super::super::y', rs), null)
  assert.equal(checkEdit({ rules: [RULE_RUST], filePath: 'src/a/b/x.rs', addedText: 'use super::super::pay;', descriptors: DS }), null)
})

test('C5 v2: Rust crate:: 命中 from/to 规则（旧启发式抓不到）', () => {
  const added = 'use crate::pay::client;'
  assert.equal(checkEdit({ rules: [RULE_RUST], filePath: 'src/auth/session.rs', addedText: added }), null)
  const hit = checkEdit({ rules: [RULE_RUST], filePath: 'src/auth/session.rs', addedText: added, descriptors: DS, files: ['Cargo.toml'] })
  assert.ok(hit)
  assert.equal(hit.to, 'src/pay/client')
  assert.equal(hit.spec, 'crate::pay::client')
})

test('C5 v2: 目录形态的 import 也能命中 /** 规则', () => {
  const hit = checkEdit({ rules: [RULE], filePath: 'src/auth/session.js', addedText: "import x from '../pay'", descriptors: DS })
  assert.ok(hit)
  assert.equal(hit.to, 'src/pay')
})

test('C5 v2: runtime 走描述符解析，deny 模式拦下 crate:: 违规', async () => {
  seed()
  // crate 根靠索引里的 marker 文件判定：补一条 Cargo.toml
  fs.appendFileSync(
    path.join(IDX, 'files.jsonl'),
    JSON.stringify({ path: 'Cargo.toml', lang: 'toml', bytes: 40, lines: 2, exports: [], imports: [], decls: [], testTitles: [], isTest: false, module: 'root' }) + '\n',
  )
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  const rsTarget = { displayPath: path.join(ROOT, 'src/auth/session.rs') }
  await assert.rejects(
    () => handler(rsTarget, { name: 'edit', args: { file_path: 'src/auth/session.rs', old_string: 'x', new_string: 'use crate::pay::client;' } }, allow),
    /违反约束/,
  )
  // 同一个文件里的合规 Rust 编辑放行
  assert.equal(await handler(rsTarget, { name: 'edit', args: { new_string: 'use crate::auth::util;' } }, allow), undefined)
})
