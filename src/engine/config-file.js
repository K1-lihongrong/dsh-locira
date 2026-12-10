/**
 * 仓库级配置（locira/config.json，可进 Git，团队共享）。
 * 优先级：CLI 参数 > 仓库配置 > 默认值。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

export const REPO_CONFIG_DEFAULTS = Object.freeze({ mode: 'write' })

function pick(obj, key, fallback, allowed) {
  const v = obj && obj[key]
  if (v === undefined) return fallback
  if (allowed && !allowed.includes(v)) return fallback
  return v
}

export function normalizeRepoConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  return {
    mode: pick(r, 'mode', REPO_CONFIG_DEFAULTS.mode, ['write', 'read-only']),
    indexDir: typeof r.indexDir === 'string' && r.indexDir ? r.indexDir : null,
  }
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
  if (['init', 'refresh', 'compact', 'scaffold', 'eject', 'ci'].includes(cmd)) return true
  if (cmd === 'rules' && pos[1] === 'approve') return true
  if (cmd === 'progress' && (opts.write || pos.includes('--write'))) return true
  return false
}
