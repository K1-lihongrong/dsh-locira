/**
 * eject：干净退出。默认 dry-run；confirm 时先备份（目录复制，零依赖）再删除。
 * 删除范围：索引目录、项目级 skill。
 */
import fsSync from 'node:fs'
import path from 'node:path'

export function ejectTargets({ root, indexDir }) {
  const targets = [path.resolve(indexDir)]
  const skill = path.join(path.resolve(root), '.dsh', 'skills', 'locira')
  if (fsSync.existsSync(skill)) targets.push(skill)
  return targets
}

export async function ejectArtifacts({ root = process.cwd(), indexDir = '.locira', confirm = false, backup = true } = {}) {
  const targets = ejectTargets({ root, indexDir })
  const existing = targets.filter((p) => fsSync.existsSync(p))
  if (!confirm) {
    return { confirmed: false, wouldRemove: existing, backup: null, removed: [] }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const backupDir = path.resolve(indexDir) + '-backup-' + stamp
  let backupPath = null
  if (backup && fsSync.existsSync(path.resolve(indexDir))) {
    fsSync.cpSync(path.resolve(indexDir), backupDir, { recursive: true })
    backupPath = backupDir
  }
  const removed = []
  for (const p of existing) {
    fsSync.rmSync(p, { recursive: true, force: true })
    removed.push(p)
  }
  return { confirmed: true, wouldRemove: existing, backup: backupPath, removed }
}
