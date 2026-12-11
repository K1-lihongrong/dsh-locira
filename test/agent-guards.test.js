import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../src/runtime/create.js'
import { buildIndex } from '../src/engine/build.js'

const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: (o) => ({ ...o, id: 'm' }) })

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-agent-'))
  const idx = path.join(root, '.locira')
  fs.mkdirSync(idx, { recursive: true })
  const row = (p, extra = {}) => JSON.stringify({ path: p, pkg: '', module: 'src', dir: 'src', lang: 'js', bytes: 10, lines: 2, doc: null, imports: [], testTitles: [], isTest: false, isDoc: false, ...extra })
  fs.writeFileSync(path.join(idx, 'files.jsonl'), [row('src/app.js'), row('dist/bundle.js', { gen: true }), row('generated/api.js', { gen: true })].join('\n') + '\n')
  fs.writeFileSync(path.join(idx, 'modules.json'), JSON.stringify({ modules: [] }))
  fs.writeFileSync(path.join(idx, 'meta.json'), JSON.stringify({ generatedFileCount: 2, fileCount: 3, symbolCount: 0, indexBytes: 100, estIndexTokens: 29, langCounts: { js: 3 }, budget: {} }))
  fs.writeFileSync(path.join(idx, 'invariants.json'), JSON.stringify({ version: 1, rules: [] }))
  return { root, idx }
}

function makeCtx(root) {
  const listeners = {}
  const tools = []
  const commands = []
  const ctx = {
    systemPrompt: { section() { return () => {} } },
    tools: { register(d) { tools.push(d); return () => {} } },
    commands: { register(d) { commands.push(d); return () => {} } },
    on(ev, fn) { (listeners[ev] ||= []).push(fn); return () => {} },
    get(name) { if (name === 'workingDirectory') return { get: () => root }; return null },
  }
  return { ctx, listeners, tools, commands }
}

const agentOf = (id = 's1') => ({ session: { id } })

test('规则面板命令：列出草稿 → 人在输入框批准 → 生效可硬拦', async () => {
  const { root, idx } = makeRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: idx, assist: 'tool', guard: { enabled: true, mode: 'deny' } })

  // 先由 Agent 提议一条草稿（只创建 draft）
  const propose = r.tools.find((t) => t.name === 'locira_propose_rule')
  assert.ok(propose, '缺少 locira_propose_rule 工具')
  const drafted = await propose.execute({ from: ['src/auth/**'], to: ['src/pay/**'], reason: '权限边界', evidence: '用户 2026-12-11 明说' }, { agent: agentOf() })
  assert.ok(drafted.text.includes('已记录草稿'), drafted.text)
  assert.ok(drafted.text.includes('/locira 批准'), drafted.text)
  const afterPropose = JSON.parse(fs.readFileSync(path.join(idx, 'invariants.json'), 'utf8'))
  assert.equal(afterPropose.rules.length, 1)
  assert.equal(afterPropose.rules[0].status, 'draft')
  assert.equal(afterPropose.rules[0].evidence, '用户 2026-12-11 明说')
  // 提议永远不能批准：Agent 侧不存在批准工具
  assert.equal(r.tools.find((t) => t.name === 'locira_approve'), undefined)

  // 人查看规则
  const list = await r.commands[0].handler({ rawInput: '规则', agent: agentOf() })
  assert.ok(list.text.includes('草稿不拦'), list.text)
  assert.ok(list.text.includes('待批准') || list.text.includes('不拦'), list.text)
  assert.ok(list.text.includes('/locira 批准'), list.text)

  // 人批准（聊天里的命令就是人的动作）
  const id = afterPropose.rules[0].id
  const approved = await r.commands[0].handler({ rawInput: '批准 ' + id, agent: agentOf() })
  assert.ok(approved.text.includes('已批准'), approved.text)
  const after = JSON.parse(fs.readFileSync(path.join(idx, 'invariants.json'), 'utf8'))
  assert.equal(after.rules[0].status, 'approved')
  assert.equal(after.rules[0].conf, 'E')
  assert.ok(after.rules[0].verified_by, '要记录批准人')
  fs.rmSync(root, { recursive: true, force: true })
})

test('一键规则守护：默认关 → 开启（warn）→ 硬拦（deny）→ 关闭', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-switch-'))
  const idx = path.join(root, '.locira')
  fs.mkdirSync(idx, { recursive: true })
  const row = (p) => JSON.stringify({ path: p, pkg: '', module: 'src', dir: 'src', lang: 'js', bytes: 10, lines: 2, doc: null, imports: [], testTitles: [], isTest: false, isDoc: false })
  fs.writeFileSync(path.join(idx, 'files.jsonl'), [row('src/auth/app.js'), row('src/pay/client.js')].join('\n') + '\n')
  fs.writeFileSync(path.join(idx, 'modules.json'), JSON.stringify({ modules: [] }))
  fs.writeFileSync(path.join(idx, 'meta.json'), JSON.stringify({ fileCount: 2, symbolCount: 0, indexBytes: 1, estIndexTokens: 1, budget: {} }))
  fs.writeFileSync(path.join(idx, 'invariants.json'), JSON.stringify({ version: 1, rules: [{ id: 'inv_auth_no_pay', kind: 'forbidden_dependency', from: ['src/auth/**'], to: ['src/pay/**'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', reason: '边界', exempt: [] }] }))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: idx, assist: 'tool' }) // 宿主默认 guard.enabled=false
  const intent = r.listeners['fs/edit-intent'][0]
  const post = r.listeners['tools/post-execute'][0]
  const agent = agentOf()
  const edit = () => ({ name: 'edit', agent, arguments: { file_path: 'src/auth/app.js', new_string: "import '../pay/client.js'" } })
  const target = { displayPath: path.join(root, 'src/auth/app.js') }

  // 默认关：预检直接放过
  assert.equal(await intent(target, edit(), async () => undefined), undefined)

  // 一键开启（warn）
  const on = await r.commands[0].handler({ rawInput: '开启规则', agent })
  assert.ok(on.text.includes('已启用'), on.text)
  const cfgFile = JSON.parse(fs.readFileSync(path.join(root, 'locira', 'config.json'), 'utf8'))
  assert.deepEqual(cfgFile.guard, { enabled: true, mode: 'warn' })
  assert.equal(await intent(target, edit(), async () => undefined), undefined) // warn 不抛
  const decided = await post(edit(), undefined, async () => ({ additionalContexts: [] }))
  assert.ok(JSON.stringify(decided.additionalContexts || []).includes('违反约束'), JSON.stringify(decided.additionalContexts))

  // 升级硬拦：预检直接拒绝
  const hard = await r.commands[0].handler({ rawInput: '硬拦规则', agent })
  assert.ok(hard.text.includes('已启用'), hard.text)
  await assert.rejects(() => intent(target, edit(), async () => undefined), /违反约束/)

  // 关闭：规则保留，但不再拦
  const off = await r.commands[0].handler({ rawInput: '关闭规则', agent })
  assert.ok(off.text.includes('已关闭'), off.text)
  assert.equal(await intent(target, edit(), async () => undefined), undefined)
  const offCfg = JSON.parse(fs.readFileSync(path.join(root, 'locira', 'config.json'), 'utf8'))
  assert.equal(offCfg.guard.enabled, false)
  fs.rmSync(root, { recursive: true, force: true })
})

test('只读仓库：提议与批准都拒绝写盘', async () => {
  const { root, idx } = makeRepo()
  fs.mkdirSync(path.join(root, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(root, 'locira', 'config.json'), JSON.stringify({ mode: 'read-only' }))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: idx, assist: 'tool' })
  const propose = r.tools.find((t) => t.name === 'locira_propose_rule')
  const out = await propose.execute({ from: ['a/**'], to: ['b/**'], reason: 'x' }, { agent: agentOf() })
  assert.ok(out.text.includes('只读'), out.text)
  const approve = await r.commands[0].handler({ rawInput: '批准 x', agent: agentOf() })
  assert.ok(approve.text.includes('只读'), approve.text)
  fs.rmSync(root, { recursive: true, force: true })
})

test('派生护栏：编辑生成物/索引产物后提醒一次，不拦编辑', async () => {
  const { root, idx } = makeRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: idx, assist: 'tool', guard: { enabled: true, mode: 'warn' } })
  const intent = r.listeners['fs/edit-intent'][0]
  const post = r.listeners['tools/post-execute'][0]
  const editOf = (rel) => ({ name: 'edit', agent: agentOf(), arguments: { file_path: rel, new_string: 'x' } })
  const runEdit = async (rel) => {
    await intent({ displayPath: path.join(root, rel) }, { agent: agentOf(), arguments: { file_path: rel, new_string: 'x' } }, async () => undefined)
    return post(editOf(rel), undefined, async () => ({ additionalContexts: [] }))
  }

  const first = await runEdit('dist/bundle.js')
  assert.ok(JSON.stringify(first.additionalContexts || []).includes('生成物'), JSON.stringify(first.additionalContexts))
  // 同一文件本次会话只提醒一次
  const again = await runEdit('dist/bundle.js')
  assert.ok(!JSON.stringify(again.additionalContexts || []).includes('生成物'))

  const indexEdit = await runEdit('.locira/invariants.json')
  assert.ok(JSON.stringify(indexEdit.additionalContexts || []).includes('.locira/'), JSON.stringify(indexEdit.additionalContexts))
  fs.rmSync(root, { recursive: true, force: true })
})

test('构建产出 gen 标记与每文件预算；3% 比例字段已删除', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-gen-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(root, 'generated'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'normal.js'), 'export function ok() { return 1 }\n')
  fs.writeFileSync(path.join(root, 'src', 'from-codegen.js'), '// @generated by a tool\nexport const a = 1\n')
  fs.writeFileSync(path.join(root, 'generated', 'api.js'), 'export const api = 2\n')
  await buildIndex({ repoRoot: root, outDir: path.join(root, '.locira'), writeSkill: false, quiet: true })
  const rows = fs.readFileSync(path.join(root, '.locira', 'files.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const byPath = new Map(rows.map((r) => [r.path, r]))
  assert.equal(byPath.get('generated/api.js').gen, true, '生成目录按路径识别')
  assert.equal(byPath.get('src/from-codegen.js').gen, true, '文件头 @generated 也要识别')
  assert.equal(byPath.get('src/normal.js').gen, undefined)
  assert.ok(!('decls' in byPath.get('src/normal.js')), 'files.jsonl 不再内联声明')
  const meta = JSON.parse(fs.readFileSync(path.join(root, '.locira', 'meta.json'), 'utf8'))
  assert.equal(meta.generatedFileCount, 2)
  assert.equal(typeof meta.budget.filesJsonlPerFileBytes, 'number')
  for (const gone of ['capPct', 'capBytes', 'exceedsCap', 'filesJsonlPctOfRepoSourceTokens', 'referenceCapPct']) {
    assert.equal(gone in meta.budget, false, '预算里不应再有 ' + gone)
  }
  fs.rmSync(root, { recursive: true, force: true })
})
