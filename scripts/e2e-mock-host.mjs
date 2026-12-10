#!/usr/bin/env node
/**
 * 真宿主 e2e（无需 API key）：本地 mock LLM + 隔离 profile，跑多步会话并断言宿主契约。
 *
 * 场景矩阵：
 *   tool       — 不应有 V0 注入，只允许一次性引导
 *   inline-b1  — turn 首步应有 C2 的 V0 注入（"模块概览"）
 *   稳定性     — 同一场景连续跑 3 次，C1 次数恒为 1
 *
 * 用法：
 *   DSH_HOME=<dsh home> node scripts/e2e-mock-host.mjs [--profile locira-v3] [--keep]
 *   （DSH_HOME 指向会话日志所在目录；Windows 多版本安装通常在 ...\deepseek-harness\homes\<id>）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startMockLlm } from './mock-llm-server.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const profile = opt('profile', 'locira-v3')
const keep = args.includes('--keep')
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const sessionsRoot = path.join(home, 'sessions')

const quoteWin = (s) => (/[\s"]/.test(String(s)) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
const run = (cmd, argv, opts = {}) => new Promise((resolve, reject) => {
  const useShell = opts.shell === true
  const child = useShell
    ? spawn([cmd, ...argv.map(quoteWin)].join(' '), { stdio: ['ignore', 'pipe', 'pipe'], shell: true, ...opts })
    : spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, ...opts })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  child.on('error', reject)
  child.on('close', (code) => resolve({ code, out }))
})

async function runScenario(mock, { assist, runs = 1, guardMode = null, edit = false, c4 = false, read = false, unmanaged = false, initTool = false }) {
  const reports = []
  for (let i = 0; i < runs; i++) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-mock-'))
    const repo = path.join(work, 'repo')
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'src', 'session.js'), 'export function login(user) { return user }\n')
    fs.writeFileSync(path.join(repo, 'src', 'pay.js'), 'export function charge(u) { return u }\n')
    if (c4) {
      fs.mkdirSync(path.join(repo, '.locira'), { recursive: true })
      fs.writeFileSync(path.join(repo, '.locira', 'invariants.json'), JSON.stringify({ version: 1, rules: [] }, null, 2) + '\n')
    }
    if (guardMode) {
      fs.mkdirSync(path.join(repo, '.locira'), { recursive: true })
      fs.writeFileSync(path.join(repo, '.locira', 'invariants.json'), JSON.stringify({
        version: 1,
        rules: [{ id: 'inv_session_no_pay', kind: 'forbidden_dependency', from: ['src/session.js'], to: ['src/pay.js'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', exempt: [] }],
      }, null, 2) + '\n')
    }
    if (!unmanaged) {
      const init = await run(process.execPath, [path.join(PKG, 'bin', 'locira.js'), 'init', '--root', repo])
      if (init.code !== 0) throw new Error('locira init failed: ' + init.out)
    }

    const patch = path.join(work, 'mock.patch.yml')
    const pluginConfig = ['  config:', '    enabled: true', '    assist: ' + assist, '    inject:', '      nudgeOncePerSession: true']
    if (guardMode) pluginConfig.push('    guard:', '      enabled: true', '      mode: ' + guardMode)
    const lines = [
      '- id: agent-default-model',
      '  config:',
      '    provider: mock',
      '    model: mock-model',
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      mock:',
      '        displayName: Mock',
      '        apiKeyEnv: MOCK_API_KEY',
      '        api: openai-completions',
      '        baseURL: http://127.0.0.1:' + mock.port + '/v1',
      '        models:',
      '          - id: mock-model',
      '            contextWindow: 32768',
      '- id: locira',
      ...pluginConfig,
      '',
    ]
    fs.writeFileSync(patch, lines.join('\n'), 'utf8')

    const prompt = edit ? '[EDIT] 请修改 src/session.js，引入 pay.js。' : read ? '[READ] 请读取 src/session.js 并说明内容。' : initTool ? '[INIT] 请初始化本仓 Locira。' : '请调用 locira_find 查询 login，然后说明结果。'
    // mock server 与脚本同进程：变异信息放父进程 env（不是 dsh 子进程 env）
    delete process.env.MOCK_MUTATE_FILE
    delete process.env.MOCK_MUTATE_CONTENT
    if (c4) {
      process.env.MOCK_MUTATE_FILE = path.join(repo, '.locira', 'invariants.json')
      process.env.MOCK_MUTATE_CONTENT = JSON.stringify({ version: 1, rules: [{ id: 'inv_late', kind: 'forbidden_dependency', from: ['src/a/**'], to: ['src/b/**'], severity: 'warn', conf: 'I', status: 'draft' }] }, null, 2) + '\n'
    }
    const env = { ...process.env, MOCK_API_KEY: 'dummy' }
    const result = await run('dsh', ['--profile', profile, '--patch', patch, prompt], { cwd: repo, env, shell: true })
    delete process.env.MOCK_MUTATE_FILE
    delete process.env.MOCK_MUTATE_CONTENT
    const session = newestSessionFile(sessionsRoot)
    if (!session) throw new Error('session log not found')
    const events = readEvents(session)
    const json = events.map((e) => JSON.stringify(e))
    const c1 = json.filter((j) => j.includes('[locira]') && j.includes('"system"'))
    const systemMessages = events.filter((e) => e.type === 'system/message')
    const toolCalls = events.filter((e) => e.type === 'tool/call' && JSON.stringify(e).includes('locira_find'))
    const toolResults = events.filter((e) => e.type === 'tool/result' && JSON.stringify(e).includes('locira find:'))
    const injected = events.filter((e) => e.type === 'agent/inbox/spliced' && JSON.stringify(e).includes('[locira]'))
    // C2 的 pre-step 注入落成 user/message（append），C3 的 additionalContexts 走 agent/inbox/spliced
    const v0 = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('模块概览'))
    const guardResults = events.filter((e) => e.type === 'tool/result' && JSON.stringify(e).includes('违反约束'))
    const guardNotices = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('违反约束'))
    const editCalls = events.filter((e) => e.type === 'tool/call' && JSON.stringify(e).includes('"name":"edit"'))
    const c4Notices = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('invariants.json 已变化'))
    const readCalls = events.filter((e) => e.type === 'tool/call' && JSON.stringify(e).includes('"name":"read"'))
    const uninitHints = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('还没有 .locira 索引'))
    const initCalls = events.filter((e) => e.type === 'tool/call' && JSON.stringify(e).includes('locira_init'))
    const v1Injected = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('摘要（自动'))
    const assistants = events.filter((e) => e.type === 'assistant/message')
    reports.push({
      assist,
      exit: result.code,
      c1Messages: c1.length,
      systemMessages: systemMessages.length,
      toolCalls: toolCalls.length,
      toolResults: toolResults.length,
      injectedContexts: injected.length,
      v0Injected: v0.length,
      editCalls: editCalls.length,
      guardBlocked: guardResults.filter((e) => JSON.stringify(e).includes('"isError":true')).length,
      guardNotices: guardNotices.length,
      c4Notices: c4Notices.length,
      readCalls: readCalls.length,
      v1Injected: v1Injected.length,
      uninitHints: uninitHints.length,
      initCalls: initCalls.length,
      assistantMessages: assistants.length,
    })
    if (unmanaged && !initTool && fs.existsSync(path.join(repo, '.locira'))) throw new Error('unmanaged repo 不应被自动初始化')
    if (initTool && !fs.existsSync(path.join(repo, '.locira', 'files.jsonl'))) throw new Error('locira_init 未建出索引')
    if (!keep) fs.rmSync(work, { recursive: true, force: true })
  }
  return reports
}

const mock = await startMockLlm()
let ok = true
try {
  const toolRuns = await runScenario(mock, { assist: 'tool', runs: 3 })
  const inlineRuns = await runScenario(mock, { assist: 'inline-b1', runs: 1 })
  const denyRuns = await runScenario(mock, { assist: 'tool', guardMode: 'deny', edit: true, runs: 1 })
  const warnRuns = await runScenario(mock, { assist: 'tool', guardMode: 'warn', edit: true, runs: 1 })
  const c4Runs = await runScenario(mock, { assist: 'inline-b2', c4: true, runs: 1 })
  const readRuns = await runScenario(mock, { assist: 'inline-b2', read: true, runs: 1 })
  const unmanagedRuns = await runScenario(mock, { assist: 'tool', unmanaged: true, runs: 1 })
  const initRuns = await runScenario(mock, { assist: 'tool', unmanaged: true, initTool: true, runs: 1 })
  const baseOk = (r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.toolCalls >= 1 && r.toolResults >= 1 && r.assistantMessages >= 1
  const toolOk = toolRuns.every((r) => baseOk(r) && r.v0Injected === 0)
  const inlineOk = inlineRuns.every((r) => baseOk(r) && r.v0Injected >= 1)
  const denyOk = denyRuns.every((r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.editCalls >= 1 && r.guardBlocked >= 1)
  const warnOk = warnRuns.every((r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.editCalls >= 1 && r.guardBlocked === 0 && r.guardNotices >= 1)
  const c4Ok = c4Runs.every((r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.c4Notices === 1)
  const readOk = readRuns.every((r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.readCalls >= 1 && r.v1Injected >= 1)
  const unmanagedOk = unmanagedRuns.every((r) => r.exit === 0 && r.c1Messages === 1 && r.systemMessages === 1 && r.uninitHints >= 1)
  const initOk = initRuns.every((r) => r.exit === 0 && r.initCalls >= 1 && r.toolResults >= 0)
  ok = toolOk && inlineOk && denyOk && warnOk && c4Ok && readOk && unmanagedOk && initOk
  console.log(JSON.stringify({ ok, tool: { pass: toolOk, runs: toolRuns }, inline: { pass: inlineOk, runs: inlineRuns }, guardDeny: { pass: denyOk, runs: denyRuns }, guardWarn: { pass: warnOk, runs: warnRuns }, c4: { pass: c4Ok, runs: c4Runs }, readV1: { pass: readOk, runs: readRuns }, unmanaged: { pass: unmanagedOk, runs: unmanagedRuns }, initTool: { pass: initOk, runs: initRuns } }, null, 2))
} catch (err) {
  console.error('[e2e] ' + (err && err.message ? err.message : String(err)))
  ok = false
} finally {
  await mock.close()
}
process.exit(ok ? 0 : 1)

function newestSessionFile(root) {
  let best = null
  const walk = (dir) => {
    let ents = []
    try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.jsonl(\.zstd)?$/.test(e.name)) continue
      const m = fs.statSync(p).mtimeMs
      if (!best || m > best.m) best = { p, m }
    }
  }
  walk(root)
  return best && best.p
}

function decompressFrames(buf) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const offsets = []
  for (let i = 0; i + 4 <= buf.length; i++) if (buf[i] === magic[0] && buf[i + 1] === magic[1] && buf[i + 2] === magic[2] && buf[i + 3] === magic[3]) offsets.push(i)
  if (offsets.length === 0) return buf
  const parts = []
  let i = 0
  while (i < offsets.length) {
    let end = offsets[i + 1] ?? buf.length
    let chunk = buf.subarray(offsets[i], end)
    let out = null
    for (let a = 0; a < offsets.length; a++) {
      try { out = zlib.zstdDecompressSync(chunk); break } catch { end = offsets[i + 2 + a] ?? buf.length; chunk = buf.subarray(offsets[i], end) }
    }
    if (out) parts.push(out)
    i++
    while (i < offsets.length && offsets[i] < end) i++
  }
  return Buffer.concat(parts)
}

function readEvents(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (/\.zstd$/.test(file)) text = decompressFrames(fs.readFileSync(file)).toString('utf8')
  const out = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* ignore */ }
  }
  return out
}
