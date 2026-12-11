/**
 * 仓库级配置（locira/config.json，可进 Git，团队共享）。
 * 优先级：CLI 参数 > 仓库配置 > 默认值。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

export const REPO_CONFIG_DEFAULTS = Object.freeze({ mode: 'write', indexDir: null, assist: null, guardEnabled: null, guardMode: null })
export const REPO_CONFIG_KEYS = Object.freeze({
  mode: ['write', 'read-only'],
  assist: ['tool', 'inline-b1', 'inline-b2'],
  guardMode: ['warn', 'block', 'deny'],
  guardEnabled: ['true', 'false'],
})

function pick(obj, key, fallback, allowed) {
  const v = obj && obj[key]
  if (v === undefined) return fallback
  if (allowed && !allowed.includes(v)) return fallback
  return v
}

export function normalizeRepoConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const guard = r.guard && typeof r.guard === 'object' ? r.guard : {}
  return {
    mode: pick(r, 'mode', REPO_CONFIG_DEFAULTS.mode, REPO_CONFIG_KEYS.mode),
    indexDir: typeof r.indexDir === 'string' && r.indexDir ? r.indexDir : null,
    assist: pick(r, 'assist', null, REPO_CONFIG_KEYS.assist),
    guardEnabled: typeof guard.enabled === 'boolean' ? guard.enabled : (typeof r.guardEnabled === 'boolean' ? r.guardEnabled : null),
    guardMode: pick(guard, 'mode', pick(r, 'guardMode', null, REPO_CONFIG_KEYS.guardMode), REPO_CONFIG_KEYS.guardMode),
  }
}

/** 写仓库配置（确定性 JSON，按固定字段顺序）；返回 {path, config}。 */
export async function setRepoConfig(root, patch) {
  const dir = path.join(path.resolve(root), 'locira')
  const p = path.join(dir, 'config.json')
  let current = {}
  try { current = JSON.parse(await fsp.readFile(p, 'utf8')) } catch (err) { if (err && err.code !== 'ENOENT') throw err }
  const next = { ...current }
  if (patch.mode !== undefined) next.mode = patch.mode
  if (patch.indexDir !== undefined) next.indexDir = patch.indexDir
  if (patch.assist !== undefined) next.assist = patch.assist
  // 注意：第二次写 guard 要基于刚合并过的 next.guard，否则同时设置 enabled+mode 时会丢字段。
  if (patch.guardEnabled !== undefined) next.guard = { ...(next.guard || current.guard || {}), enabled: patch.guardEnabled }
  if (patch.guardMode !== undefined) next.guard = { ...(next.guard || current.guard || {}), mode: patch.guardMode }
  const ordered = {}
  for (const k of ['mode', 'indexDir', 'assist', 'guard']) if (next[k] !== undefined) ordered[k] = next[k]
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(p, JSON.stringify(ordered, null, 2) + '\n', 'utf8')
  return { path: p, config: normalizeRepoConfig(ordered) }
}

/** 读取 <root>/locira/config.json 或 <indexDir>/config.json；缺失返回默认。 */
export async function loadRepoConfig(root, indexDir) {
  const candidates = [
    path.join(path.resolve(root), 'locira', 'config.json'),
    path.join(path.resolve(indexDir), 'config.json'),
  ]
  for (const p of candidates) {
    try {
      const text = await fsp.readFile(p, 'utf8')
      return { ...normalizeRepoConfig(JSON.parse(text)), path: p, exists: true }
    } catch (err) {
      if (err && err.code === 'ENOENT') continue
      return { ...REPO_CONFIG_DEFAULTS, path: p, exists: false, warning: '配置读取失败：' + err.message }
    }
  }
  return { ...REPO_CONFIG_DEFAULTS, path: candidates[0], exists: false }
}

export function isReadOnly(repoConfig, cli = {}) {
  return cli.readOnly === true || (repoConfig && repoConfig.mode === 'read-only')
}

/** 命令是否写盘。 */
export function isWriteCommand(cmd, pos = [], opts = {}) {
  // 逃生口：只读模式下仍允许把 mode 改回 write，否则会把自己锁死
  if (cmd === 'config' && pos[1] === 'set' && pos[2] === 'mode' && pos[3] === 'write') return false
  if (cmd === 'config' && pos[1] === 'set') return true
  if (['init', 'refresh', 'compact', 'scaffold', 'eject', 'ci'].includes(cmd)) return true
  if (cmd === 'rules' && ['approve', 'add', 'rm', 'remove'].includes(pos[1])) return true
  if (cmd === 'progress' && (opts.write || pos.includes('--write'))) return true
  return false
}
