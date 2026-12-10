/**
 * doctor：校验产物自洽（meta 与文件一致、digest 对得上、账本可解析）。
 * 纯读，不改任何文件。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const digest = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)

async function readMaybe(p) {
  try { return await fsp.readFile(p, 'utf8') } catch (err) { if (err && err.code === 'ENOENT') return null; throw err }
}

export async function runDoctor(indexDir) {
  const checks = []
  const add = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail })
  const metaText = await readMaybe(path.join(indexDir, 'meta.json'))
  if (!metaText) {
    add('meta.json 存在', false, '缺失，先跑 locira init')
    return { ok: false, checks }
  }
  let meta
  try { meta = JSON.parse(metaText) } catch (err) {
    add('meta.json 可解析', false, err.message)
    return { ok: false, checks }
  }
  add('meta.json 可解析', true)

  const filesText = await readMaybe(path.join(indexDir, 'files.jsonl'))
  if (filesText == null) add('files.jsonl 存在', false, '缺失')
  else {
    add('files.jsonl 存在', true)
    const lineCount = filesText.split('\n').filter((l) => l.trim()).length
    add('files.jsonl 行数 = meta.fileCount', lineCount === meta.fileCount, `${lineCount} vs ${meta.fileCount}`)
    if (meta.filesJsonlDigest) add('files.jsonl digest 匹配', digest(filesText) === meta.filesJsonlDigest, `${digest(filesText)} vs ${meta.filesJsonlDigest}`)
    else add('meta 含 filesJsonlDigest', false, '旧版索引；重跑 locra init')
  }

  for (const [file, key] of [['context.md', 'contextDigest'], ['progress.md', 'progressDigest']]) {
    const text = await readMaybe(path.join(indexDir, file))
    if (text == null) { add(file + ' 存在', false, '缺失'); continue }
    add(file + ' 存在', true)
    if (meta[key]) add(file + ' digest 匹配', digest(text) === meta[key], `${digest(text)} vs ${meta[key]}`)
    else add('meta.' + key, false, '缺失')
  }

  const readme = await readMaybe(path.join(indexDir, 'README.locira.md'))
  add('README.locira.md 存在', readme != null, readme == null ? '缺失（不装插件可读交付物）' : '')

  const ledgerText = await readMaybe(path.join(indexDir, 'ledger.jsonl'))
  if (ledgerText != null) {
    let bad = 0
    for (const line of ledgerText.split('\n')) {
      if (!line.trim()) continue
      try { JSON.parse(line) } catch { bad++ }
    }
    add('ledger.jsonl 可解析', bad === 0, bad ? bad + ' 行损坏' : '')
  }

  const inv = await readMaybe(path.join(indexDir, 'invariants.json'))
  if (inv != null) {
    try { JSON.parse(inv); add('invariants.json 可解析', true) } catch (err) { add('invariants.json 可解析', false, err.message) }
  }

  return { ok: checks.every((c) => c.ok), checks }
}
