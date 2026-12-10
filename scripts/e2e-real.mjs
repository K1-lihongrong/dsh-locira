#!/usr/bin/env node
/**
 * 真实 provider 缓存 A/B：同一 prompt、同一临时仓库，跑两个 profile：
 *   base   — headless 模板，无插件
 *   plugin — 同一个模板 + link 安装 dsh-Locira（默认 tool 模式）
 * 从会话日志 usage 读 inputTokens / cacheReadTokens，输出对比。
 *
 * 用法（需要 DEEPSEEK_API_KEY 与 DSH_HOME）：
 *   DSH_HOME=<dsh home> DEEPSEEK_API_KEY=... node scripts/e2e-real.mjs [--keep]
 *
 * 安全：key 只从环境变量读，从不打印、不写盘；临时仓库跑完删除；不需要时也会删掉自建 profile。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const key = process.env.DEEPSEEK_API_KEY
const home = process.env.DSH_HOME
if (!key) { console.error('[e2e] 缺少 DEEPSEEK_API_KEY'); process.exit(2) }
if (!home) { console.error('[e2e] 缺少 DSH_HOME（会话日志目录）'); process.exit(2) }
const sessionsRoot = path.join(home, 'sessions')
const BASE_PROFILE = 'locira-real-base'
const PLUGIN_PROFILE = 'locira-real-plugin'

const quoteWin = (s) => (/[\s"]/.test(String(s)) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
const run = (cmd, argv, opts = {}) => new Promise((resolve, reject) => {
  const child = spawn([cmd, ...argv.map(quoteWin)].join(' '), { stdio: ['ignore', 'pipe', 'pipe'], shell: true, ...opts })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  child.on('error', reject)
  child.on('close', (code) => resolve({ code, out }))
})
const env = { ...process.env, DEEPSEEK_API_KEY: key }
// 让子进程显式继承同一个 home
env.DSH_HOME = home

async function ensureProfiles() {
  let r = await run('dsh', ['--profile', BASE_PROFILE, '--from-default-profile', 'headless', '--dump-config'], { env })
  if (r.code !== 0) throw new Error('创建 base profile 失败：' + r.out.slice(-500))
  r = await run('dsh', ['--profile', PLUGIN_PROFILE, '--from-default-profile', 'headless', '--dump-config'], { env })
  if (r.code !== 0) throw new Error('创建 plugin profile 失败：' + r.out.slice(-500))
  await run('dsh', ['plugin', '--profile', PLUGIN_PROFILE, 'remove', 'dsh-locira'], { env })
  r = await run('dsh', ['plugin', '--profile', PLUGIN_PROFILE, 'add', 'link:' + PKG.replace(/\\/g, '/')], { env })
  if (r.code !== 0) throw new Error('安装插件失败：' + r.out.slice(-500))
}

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-real-'))
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(repo, 'src', 'f' + i + '.js'), 'export function fn' + i + '() { return ' + i + ' }\n')
  return repo
}

async function initIndex(repo) {
  const r = await run(process.execPath, [path.join(PKG, 'bin', 'locira.js'), 'init', '--root', repo, '--no-skill'], { env })
  if (r.code !== 0) throw new Error('init 失败：' + r.out.slice(-500))
}

async function runSession(profile, repo, prompt) {
  const started = Date.now()
  const r = await run('dsh', ['--profile', profile, prompt], { cwd: repo, env })
  return { code: r.code, out: r.out, ms: Date.now() - started }
}

function newestSession() {
  let best = null
  const walk = (d) => {
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.jsonl(\.zstd)?$/.test(e.name)) continue
      const m = fs.statSync(p).mtimeMs
      if (!best || m > best.m) best = { p, m }
    }
  }
  walk(sessionsRoot)
  return best && best.p
}
function decompressFrames(buf) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const offs = []
  for (let i = 0; i + 4 <= buf.length; i++) if (buf[i] === magic[0] && buf[i + 1] === magic[1] && buf[i + 2] === magic[2] && buf[i + 3] === magic[3]) offs.push(i)
  if (!offs.length) return buf
  const parts = []
  let i = 0
  while (i < offs.length) {
    let end = offs[i + 1] ?? buf.length
    let chunk = buf.subarray(offs[i], end)
    let out = null
    for (let a = 0; a < offs.length; a++) {
      try { out = zlib.zstdDecompressSync(chunk); break } catch { end = offs[i + 2 + a] ?? buf.length; chunk = buf.subarray(offs[i], end) }
    }
    if (out) parts.push(out)
    i++
    while (i < offs.length && offs[i] < end) i++
  }
  return Buffer.concat(parts)
}
function readEvents(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (/\.zstd$/.test(file)) text = decompressFrames(fs.readFileSync(file)).toString('utf8')
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

function summarize(events) {
  const usages = events.filter((e) => e.type === 'assistant/message' && e.data?.usage).map((e) => e.data.usage)
  const sum = (k) => usages.reduce((a, u) => a + (u[k] || 0), 0)
  const readCalls = events.filter((e) => e.type === 'tool/call' && e.data?.name === 'read').length
  const lociraCalls = events.filter((e) => e.type === 'tool/call' && String(e.data?.name || '').startsWith('locira')).length
  const injected = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && String(JSON.stringify(e)).includes('[locira]')).length
  const systemMessages = events.filter((e) => e.type === 'system/message').length
  const steps = usages.length
  const first = usages[0] || {}
  const steady = usages.slice(1)
  const steadyCache = steady.reduce((a, u) => a + (u.cacheReadTokens || 0), 0)
  const steadyInput = steady.reduce((a, u) => a + (u.inputTokens || 0), 0)
  return {
    steps, readCalls, lociraCalls, injected, systemMessages,
    inputTokens: sum('inputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    outputTokens: sum('outputTokens'),
    totalPromptTokens: sum('inputTokens') + sum('cacheReadTokens'),
    cacheRatio: sum('inputTokens') + sum('cacheReadTokens') ? +(100 * sum('cacheReadTokens') / (sum('inputTokens') + sum('cacheReadTokens'))).toFixed(2) : null,
    firstStep: { input: first.inputTokens || 0, cacheRead: first.cacheReadTokens || 0 },
    steadyCacheRatio: steadyCache + steadyInput ? +(100 * steadyCache / (steadyCache + steadyInput)).toFixed(2) : null,
  }
}

const prompt = '请依次用 read 工具读取 src/f1.js、src/f2.js、src/f3.js、src/f4.js、src/f5.js（每个文件调用一次），最后用一句话总结这 5 个文件的内容。'
const repo = makeRepo()
const report = { prompt, repo, runs: {} }
try {
  await ensureProfiles()
  await initIndex(repo)
  for (const [label, profile] of [['baseline', BASE_PROFILE], ['plugin', PLUGIN_PROFILE]]) {
    const before = newestSession()
    const r = await runSession(profile, repo, prompt)
    if (r.code !== 0) { report.runs[label] = { error: true, exit: r.code, tail: r.out.slice(-800) }; continue }
    const after = newestSession()
    if (!after || after === before) { report.runs[label] = { error: 'no new session log' }; continue }
    report.runs[label] = { exit: 0, ms: r.ms, session: path.basename(path.dirname(after)), ...summarize(readEvents(after)) }
  }
  const b = report.runs.baseline, p = report.runs.plugin
  report.verdict = b && p && !b.error && !p.error && b.exit === 0 && p.exit === 0 && b.readCalls >= 5 && p.readCalls >= 5 && b.systemMessages === 1 && p.systemMessages === 1
  console.log(JSON.stringify(report, null, 2))
} finally {
  if (!keep) {
    try { fs.rmSync(repo, { recursive: true, force: true }) } catch {}
    for (const prof of [BASE_PROFILE, PLUGIN_PROFILE]) {
      try { fs.rmSync(path.join(home, 'profiles', prof), { recursive: true, force: true }) } catch {}
    }
  }
}
process.exit(report.verdict ? 0 : 1)
