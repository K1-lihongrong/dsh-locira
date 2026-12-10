#!/usr/bin/env node
/**
 * 真实任务试用记录（alpha log）—— 你不用手填任何数字。
 *
 * 一个会话跑完，执行一条命令：脚本自己从 DSH 会话日志里抽出用量（token / 缓存命中 /
 * 工具调用 / 注入），追加一行 JSONL 到 docs/alpha-log.jsonl。你只需要给这次任务起个名字，
 * 说明它属于哪一臂。
 *
 * 用法：
 *   node scripts/alpha-log.mjs add --task "修登录超时"
 *   node scripts/alpha-log.mjs add --task "修登录超时" --arm baseline      # 同任务的 grep 对照臂
 *   node scripts/alpha-log.mjs add --dry-run --task "先看看"                 # 只打印，不写盘
 *   node scripts/alpha-log.mjs list                                        # 最近会话（确认记哪一次）
 *   node scripts/alpha-log.mjs summary                                     # 汇总 + 配对对比 + 告警
 *
 * 选项：--session <id前缀> 指定会话（默认取最新）；--note "<备注>"；--home <DSH_HOME>
 *
 * 说明：会话日志解码逻辑与 scripts/e2e-real.mjs 同源（多帧 zstd；那边是 A/B 自动跑，
 * 这边是人工跑完后补记）。日志只读，不改任何东西。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOG = path.join(ROOT, 'docs', 'alpha-log.jsonl')

// ---------------------------------------------------------------- argv
const argv = process.argv.slice(2)
const cmd = argv[0] || 'help'
const opt = (name, dflt = null) => {
  const i = argv.indexOf('--' + name)
  if (i === -1) return dflt
  const v = argv[i + 1]
  return v && !String(v).startsWith('--') ? v : true
}
const flag = (name) => argv.includes('--' + name)

// ---------------------------------------------------------------- 会话日志
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function decompressFrames(buf) {
  const offs = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i)
  }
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

function parseEvents(text) {
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

function readEvents(file) {
  const buf = fs.readFileSync(file)
  const text = /\.zstd$/.test(file) ? decompressFrames(buf).toString('utf8') : buf.toString('utf8')
  return parseEvents(text)
}

function homeDir() {
  const h = opt('home') || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return String(h)
}

/** 列出会话日志（按修改时间倒序）；id 取会话目录名。 */
function listSessions(home) {
  const root = path.join(home, 'sessions')
  const out = []
  const walk = (d) => {
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.jsonl(\.zstd)?$/.test(e.name)) continue
      const st = fs.statSync(p)
      out.push({ file: p, id: path.basename(path.dirname(p)), bytes: st.size, mtimeMs: st.mtimeMs })
    }
  }
  walk(root)
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** 只解第一帧，够拿 session 元信息（列表用，快）。 */
function sessionMeta(file) {
  try {
    const events = readEvents(file)
    const s = events.find((e) => e && e.type === 'session') || {}
    return { id: s.id || path.basename(path.dirname(file)), cwd: s.cwd || '', createdAt: s.createdAt || null, agentPreset: s.agentPreset || '' }
  } catch {
    return { id: path.basename(path.dirname(file)), cwd: '', createdAt: null, agentPreset: '' }
  }
}

// ---------------------------------------------------------------- 指标
function summarize(events) {
  const usages = events.filter((e) => e.type === 'assistant/message' && e.data && e.data.usage).map((e) => e.data.usage)
  const sum = (k) => usages.reduce((a, u) => a + (u[k] || 0), 0)
  // 工具调用有两种落点：普通会话是 tool/call；PTC 会话外层只有 run_code，真实调用记在
  // tool/ptc-dispatch（同一 subCallId 有 start/result 两条，按 id 去重）。两种都要数，
  // 否则 PTC 会话会永远显示 0 次 read / 0 次 locira 调用，把试点数据污染成「没调用」。
  const calls = []
  const seen = new Set()
  for (const e of events) {
    if (e.type === 'tool/call') {
      const id = (e.data && e.data.callId) || 'c' + e.seq
      if (seen.has(id)) continue
      seen.add(id)
      calls.push(String((e.data && e.data.name) || ''))
    } else if (e.type === 'tool/ptc-dispatch') {
      const id = (e.data && e.data.subCallId) || 'p' + e.seq
      if (seen.has(id)) continue
      seen.add(id)
      calls.push(String((e.data && e.data.name) || ''))
    }
  }
  // run_code 是 PTC 的外层包装，不算一次「任务动作」
  const real = calls.filter((n) => n && n !== 'run_code')
  const lociraCalls = real.filter((n) => n.startsWith('locira')).length
  const readCalls = real.filter((n) => n === 'read').length
  const injected = events.filter((e) => (e.type === 'user/message' || e.type === 'agent/inbox/spliced') && JSON.stringify(e).includes('[locira]')).length
  const turns = events.filter((e) => e.type === 'turn/start').length
  const systemMessages = events.filter((e) => e.type === 'system/message').length
  const input = sum('inputTokens')
  const cacheRead = sum('cacheReadTokens')
  const totalPrompt = input + cacheRead
  const steady = usages.slice(1)
  const sCache = steady.reduce((a, u) => a + (u.cacheReadTokens || 0), 0)
  const sInput = steady.reduce((a, u) => a + (u.inputTokens || 0), 0)
  return {
    turns,
    steps: usages.length,
    toolCalls: real.length,
    readCalls,
    lociraCalls,
    injected,
    systemMessages,
    inputTokens: input,
    cacheReadTokens: cacheRead,
    outputTokens: sum('outputTokens'),
    totalPromptTokens: totalPrompt,
    cacheRatio: totalPrompt ? +(100 * cacheRead / totalPrompt).toFixed(2) : null,
    steadyCacheRatio: sCache + sInput ? +(100 * sCache / (sCache + sInput)).toFixed(2) : null,
    promptPerStep: usages.length ? Math.round(totalPrompt / usages.length) : null,
  }
}

// ---------------------------------------------------------------- add
function doAdd() {
  const task = opt('task')
  if (!task || task === true) {
    console.error('缺少 --task "<这次在做什么>"。用法：node scripts/alpha-log.mjs add --task "修登录超时"')
    process.exit(2)
  }
  const home = homeDir()
  const sessions = listSessions(home)
  if (!sessions.length) {
    console.error('[alpha-log] 在 ' + path.join(home, 'sessions') + ' 下没找到会话日志')
    process.exit(2)
  }
  const want = opt('session')
  const target = want && want !== true
    ? sessions.find((s) => s.id.includes(String(want))) || (console.error('[alpha-log] 没有匹配 --session ' + want + ' 的会话'), null)
    : sessions[0]
  if (!target) process.exit(2)

  const events = readEvents(target.file)
  const meta = events.find((e) => e && e.type === 'session') || {}
  const m = summarize(events)
  const autoArm = m.lociraCalls > 0 || m.injected > 0 ? 'locira' : 'baseline'
  const armArg = opt('arm')
  const arm = armArg && armArg !== true ? String(armArg) : autoArm
  if (!['locira', 'baseline'].includes(arm)) {
    console.error('[alpha-log] --arm 只能是 locira 或 baseline')
    process.exit(2)
  }
  if (armArg && armArg !== true && arm !== autoArm) {
    console.error('[alpha-log] 注意：自动判定的臂是 ' + autoArm + '，按你指定的 ' + arm + ' 记录')
  }
  const row = {
    at: new Date().toISOString(),
    task: String(task),
    arm,
    session: meta.id || target.id,
    cwd: meta.cwd || '',
    agentPreset: meta.agentPreset || '',
    ...m,
    note: opt('note') && opt('note') !== true ? String(opt('note')) : '',
  }
  if (flag('dry-run')) {
    console.log(JSON.stringify(row, null, 2))
    console.error('[alpha-log] --dry-run：未写入 ' + path.relative(ROOT, LOG))
    return
  }
  fs.appendFileSync(LOG, JSON.stringify(row) + '\n')
  console.log('[alpha-log] 已记录 → ' + path.relative(ROOT, LOG))
  console.log('  task=' + row.task + '  arm=' + row.arm + '  steps=' + row.steps + '  toolCalls=' + row.toolCalls +
    '  lociraCalls=' + row.lociraCalls + '  cacheRatio=' + row.cacheRatio + '%')
  if (row.arm === 'locira' && row.lociraCalls === 0 && row.injected === 0) {
    console.error('  ⚠ 记成 locira 臂，但这次没有任何 locira 工具调用/注入——确认插件是否启用')
  }
  console.error('  提示：想让这次任务有对照，用 --arm baseline 再记一次（同一 --task 名）')
}

// ---------------------------------------------------------------- list
function doList() {
  const home = homeDir()
  const limit = Number(opt('limit') || 10)
  const sessions = listSessions(home).slice(0, limit)
  if (!sessions.length) { console.log('没有会话日志：' + path.join(home, 'sessions')); return }
  console.log('home = ' + home)
  for (const s of sessions) {
    const meta = sessionMeta(s.file)
    const when = new Date(s.mtimeMs).toISOString().replace('T', ' ').slice(0, 19)
    console.log('  ' + when + '  ' + (s.bytes / 1024).toFixed(0).padStart(6) + 'KB  ' + meta.id.slice(0, 30).padEnd(30) + '  ' + (meta.cwd || '?'))
  }
}

// ---------------------------------------------------------------- summary
function readLog() {
  if (!fs.existsSync(LOG)) return []
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

function avg(nums) {
  const v = nums.filter((n) => typeof n === 'number' && Number.isFinite(n))
  return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : null
}

function doSummary() {
  const rows = readLog()
  if (!rows.length) {
    console.log('还没有记录。跑完一个任务后执行：node scripts/alpha-log.mjs add --task "<这次在做什么>"')
    return
  }
  const byArm = { locira: [], baseline: [] }
  for (const r of rows) (byArm[r.arm] || (byArm[r.arm] = [])).push(r)
  console.log('记录数：' + rows.length + '（locira ' + (byArm.locira || []).length + ' / baseline ' + (byArm.baseline || []).length + '）\n')
  console.log('按臂平均（每会话）：')
  console.log('  arm       n   steps  每步prompt  toolCalls  readCalls  lociraCalls  缓存命中%')
  for (const arm of ['locira', 'baseline']) {
    const g = byArm[arm] || []
    if (!g.length) continue
    console.log('  ' + arm.padEnd(9) + String(g.length).padStart(2) + '  ' +
      String(avg(g.map((r) => r.steps))).padStart(6) + '  ' +
      String(avg(g.map((r) => r.promptPerStep))).padStart(9) + '  ' +
      String(avg(g.map((r) => r.toolCalls))).padStart(9) + '  ' +
      String(avg(g.map((r) => r.readCalls))).padStart(9) + '  ' +
      String(avg(g.map((r) => r.lociraCalls))).padStart(11) + '  ' +
      String(avg(g.map((r) => r.cacheRatio))).padStart(8))
  }
  // 配对：同一 task 两个臂都记过
  const tasks = new Map()
  for (const r of rows) {
    if (!tasks.has(r.task)) tasks.set(r.task, {})
    tasks.get(r.task)[r.arm] = r
  }
  const paired = [...tasks].filter(([, v]) => v.locira && v.baseline)
  if (paired.length) {
    console.log('\n配对任务（同一 --task 各记一次）：')
    console.log('  task                                     steps  base→locira   每步prompt base→locira   read base→locira')
    for (const [task, v] of paired) {
      const d = (a, b) => (b ? a + '→' + b : a + '→')
      const pct = (a, b) => (a && b ? ' (' + (b > a ? '+' : '') + Math.round(100 * (b - a) / a) + '%)' : '')
      console.log('  ' + task.slice(0, 40).padEnd(40) +
        '  ' + d(v.baseline.steps, v.locira.steps).padEnd(13) +
        '  ' + (d(v.baseline.promptPerStep, v.locira.promptPerStep) + pct(v.baseline.promptPerStep, v.locira.promptPerStep)).padEnd(26) +
        '  ' + d(v.baseline.readCalls, v.locira.readCalls))
    }
  } else {
    console.log('\n配对任务：还没有。想让某个任务有对照，用同样的 --task 名再记一次另一臂。')
  }
  // 告警
  const warn = []
  for (const r of byArm.locira || []) {
    if (r.lociraCalls === 0 && r.injected === 0) warn.push('locira 臂但没有 locira 调用/注入：' + r.task + '（session ' + String(r.session).slice(0, 20) + '）')
    if (typeof r.cacheRatio === 'number' && r.cacheRatio < 90 && r.steps > 3) warn.push('缓存命中偏低 ' + r.cacheRatio + '%：' + r.task)
    if (r.systemMessages !== 1) warn.push('system 消息 ' + r.systemMessages + ' 条（应为 1）：' + r.task)
  }
  if (warn.length) {
    console.log('\n需要看一眼：')
    for (const w of warn) console.log('  - ' + w)
  }
}

function doHelp() {
  console.log('用法：')
  console.log('  node scripts/alpha-log.mjs add --task "<任务描述>" [--arm auto|locira|baseline] [--session <id前缀>] [--note "<备注>"] [--dry-run]')
  console.log('  node scripts/alpha-log.mjs list [--limit 10]')
  console.log('  node scripts/alpha-log.mjs summary')
  console.log('')
  console.log('数字全部来自 DSH 会话日志（' + path.join(homeDir(), 'sessions') + '），不需要手填。')
  console.log('记录落在 ' + path.relative(ROOT, LOG))
}

const isMain = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  if (cmd === 'add') doAdd()
  else if (cmd === 'list') doList()
  else if (cmd === 'summary') doSummary()
  else doHelp()
}

export { summarize, parseEvents, decompressFrames, listSessions, sessionMeta, readEvents }
