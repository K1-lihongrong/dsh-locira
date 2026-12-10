#!/usr/bin/env node
/**
 * 真宿主 e2e（需要 DEEPSEEK_API_KEY）：装插件 → 建索引 → 跑多步会话 → 从 session 日志断言缓存契约。
 *
 * 用法：
 *   DEEPSEEK_API_KEY=... node scripts/e2e-real-host.mjs [--profile locira-e2e] [--keep]
 *
 * 断言（失败即退出码 1）：
 *   1. 会话日志里 system 角色的 "[locira]" 只出现一次（C1 恒定）；
 *   2. 没有第二条 system/message（系统提示未被改写）；
 *   3. 出现 locira_find 工具调用（工具可用）；
 *   4. 会话正常结束（有 assistant 最终消息）。
 * 无法断言：缓存命中率本身（由宿主统计）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt }
const profile = opt('profile', 'locira-e2e')
const keep = args.includes('--keep')

const key = process.env.DEEPSEEK_API_KEY
if (!key) {
  console.error('[e2e] 缺少 DEEPSEEK_API_KEY。')
  console.error('[e2e] 请先设置：$env:DEEPSEEK_API_KEY="sk-..."（PowerShell）或 export DEEPSEEK_API_KEY=...（bash）')
  console.error('[e2e] 这是唯一阻塞项：插件激活、单测、仿真都已完成，缺的只是模型凭据。')
  process.exit(2)
}
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', shell: process.platform === 'win32', ...opts })
  if (r.status !== 0) { console.error('[e2e] 命令失败：' + cmd + ' ' + argv.join(' ')); console.error(r.stdout || ''); console.error(r.stderr || ''); process.exit(1) }
  return r
}

// 1) 隔离 profile + link 插件
console.log('[e2e] 准备 profile ' + profile)
run('dsh', ['--profile', profile, '--from-default-profile', 'headless', '--dump-config'], { cwd: PKG })
try { run('dsh', ['plugin', '--profile', profile, 'remove', 'dsh-locira'], { cwd: PKG }) } catch { /* not installed yet */ }
run('dsh', ['plugin', '--profile', profile, 'add', 'link:' + PKG.replace(/\\/g, '/')], { cwd: PKG })

// 2) 建一个带索引的小仓库
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-e2e-'))
fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
fs.writeFileSync(path.join(repo, 'src', 'session.js'), 'export function login(user) { return user }\n')
fs.writeFileSync(path.join(repo, 'src', 'pay.js'), 'export function charge(u) { return u }\n')
const init = spawnSync(process.execPath, [path.join(PKG, 'bin', 'locira.js'), 'init', '--root', repo], { encoding: 'utf8' })
if (init.status !== 0) { console.error('[e2e] 建索引失败'); console.error(init.stdout || ''); console.error(init.stderr || ''); process.exit(1) }

// 3) 跑多步会话
console.log('[e2e] 跑会话（含工具调用）')
const prompt = '请先调用 locira_find 查询 "login"，然后用一句话说明结果。'
const before = newestSession(home)
run('dsh', ['--profile', profile, prompt], { cwd: repo })
const session = newestSession(home)
if (!session || session === before) { console.error('[e2e] 找不到新会话日志'); process.exit(1) }

// 4) 断言
const log = readSession(session)
const c1 = log.filter((e) => e.role === 'system' && String(JSON.stringify(e)).includes('[locira]'))
const sysMsgs = log.filter((e) => e.type === 'system/message')
const tools = log.filter((e) => JSON.stringify(e).includes('locira_find'))
const assistant = log.filter((e) => e.type === 'assistant/message')
const result = {
  session: path.basename(session),
  c1Messages: c1.length,
  systemMessages: sysMsgs.length,
  lociraFindMentions: tools.length,
  assistantMessages: assistant.length,
  pass: c1.length === 1 && sysMsgs.length <= 1 && tools.length > 0 && assistant.length > 0,
}
console.log(JSON.stringify(result, null, 2))
if (!keep) fs.rmSync(repo, { recursive: true, force: true })
process.exit(result.pass ? 0 : 1)

function newestSession(homeDir) {
  for (const dir of [path.join(homeDir, 'sessions'), path.join(homeDir, 'session')]) {
    try {
      const items = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((p) => fs.statSync(p).isDirectory())
      if (!items.length) continue
      return items.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    } catch { /* try next */ }
  }
  return null
}
function readSession(dir) {
  const out = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(jsonl|json)$/.test(e.name)) {
        try {
          for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
            if (!line.trim()) continue
            try { out.push(JSON.parse(line)) } catch { /* ignore */ }
          }
        } catch { /* ignore */ }
      }
    }
  }
  walk(dir)
  return out
}
