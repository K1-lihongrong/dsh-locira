#!/usr/bin/env node
/**
 * 真宿主 e2e（无需 API key）：用本地 mock LLM 跑一次多步会话，验证
 *   1) C1 在 system 消息里只出现一次；
 *   2) 没有第二条 system/message（系统提示未被改写）；
 *   3) locira_find 被调用；
 *   4) 会话正常结束（有 assistant 消息）。
 * 用法：node scripts/e2e-mock-host.mjs [--profile locira-v3] [--keep]
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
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

if (!process.env.DSH_HOME) {
  // dsh CLI wrapper finds its own home; we only need it to locate session logs.
  const wrapper = process.env.DSH_HOME_CANDIDATE
  if (wrapper) process.env.DSH_HOME = wrapper
}
const sessionsRoot = path.join(process.env.DSH_HOME || home, 'sessions')

const quoteWin = (s) => (/[\s"]/.test(String(s)) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
const run = (cmd, argv, opts = {}) => new Promise((resolve, reject) => {
  const useShell = opts.shell === true
  const child = useShell
    ? spawn([cmd, ...argv.map(quoteWin)].join(' '), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: true, ...opts })
    : spawn(cmd, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: false, ...opts })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  child.on('error', reject)
  child.on('close', (code) => resolve({ code, out }))
})

const mock = await startMockLlm()
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-mock-e2e-'))
const repo = path.join(work, 'repo')
fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
fs.writeFileSync(path.join(repo, 'src', 'session.js'), 'export function login(user) { return user }\n')
fs.writeFileSync(path.join(repo, 'src', 'pay.js'), 'export function charge(u) { return u }\n')

const init = await run(process.execPath, [path.join(PKG, 'bin', 'locira.js'), 'init', '--root', repo])
if (init.code !== 0) { console.error(init.out); process.exit(1) }

const patch = path.join(work, 'mock.patch.yml')
fs.writeFileSync(patch, [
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
  '',
].join('\n'), 'utf8')

const started = Date.now()
const result = await run('dsh', ['--profile', profile, '--patch', patch, '请调用 locira_find 查询 login，然后说明结果。'], { cwd: repo, env: { ...process.env, MOCK_API_KEY: 'dummy' }, shell: true })
console.log('[e2e] dsh exit=' + result.code + ' (' + Math.round((Date.now() - started) / 1000) + 's)')
if (result.code !== 0) console.log(result.out.slice(-2000))

const session = newestSessionFile(sessionsRoot)
if (!session) { console.error('[e2e] 找不到会话日志'); await mock.close(); process.exit(1) }
const events = readEvents(session)
const json = events.map((e) => JSON.stringify(e))
const c1 = json.filter((j) => j.includes('[locira]') && j.includes('"system"'))
const systemMessages = events.filter((e) => e.type === 'system/message')
const toolCalls = events.filter((e) => e.type === 'tool/call' && JSON.stringify(e).includes('locira_find'))
const toolResults = events.filter((e) => e.type === 'tool/result' && JSON.stringify(e).includes('locira find:'))
const injected = events.filter((e) => e.type === 'agent/inbox/spliced' && JSON.stringify(e).includes('[locira]'))
const assistants = events.filter((e) => e.type === 'assistant/message')
const report = {
  session: path.basename(session),
  c1Messages: c1.length,
  systemMessages: systemMessages.length,
  toolCalls: toolCalls.length,
  toolResults: toolResults.length,
  injectedContexts: injected.length,
  assistantMessages: assistants.length,
  pass: c1.length === 1 && systemMessages.length === 1 && toolCalls.length >= 1 && toolResults.length >= 1 && assistants.length >= 1,
}
console.log(JSON.stringify(report, null, 2))
await mock.close()
if (!keep) fs.rmSync(work, { recursive: true, force: true })
process.exit(report.pass ? 0 : 1)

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
  // session 日志是多个 zstd frame 顺序拼接；逐帧解压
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
