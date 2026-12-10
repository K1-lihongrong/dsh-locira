/**
 * 记录账本：append-only 的 upsert/rekey/fold 行，支撑 show --history 与世代折叠。
 * 纯函数；不含时间戳（确定性）。
 *
 * 行格式：
 *   {op:'upsert', id, rev, sig, deleted?, payload?}
 *   {op:'rekey',  id, rev, from, to}
 *   {op:'fold',   id, gen, revs, archive_ref:{file,count,start}}
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

export function sigOf(entry) {
  const basis = JSON.stringify({
    path: entry.path,
    module: entry.module,
    doc: entry.doc ?? null,
    decls: (entry.decls || []).map((d) => [d.name, d.kind, d.line, d.end ?? null]),
    exports: (entry.exports || []).map((d) => [d.name, d.kind, d.line]),
    imports: entry.imports || [],
    testTitles: entry.testTitles || [],
    isTest: !!entry.isTest,
    deleted: !!entry.deleted,
  })
  return crypto.createHash('sha256').update(basis, 'utf8').digest('hex').slice(0, 16)
}

/** 解析账本 JSONL；坏行忽略。 */
export function parseLedger(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    const t = line.trim()
    if (!t) continue
    try {
      const row = JSON.parse(t)
      if (row && typeof row.op === 'string' && typeof row.id === 'string') rows.push(row)
    } catch {
      /* ignore corrupt line */
    }
  }
  return rows
}

export function serializeLedger(rows) {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')
}

/** 有效状态：每个 id 取最大 rev 的 upsert；fold/rekey 行不参与。 */
export function effectiveRows(rows) {
  const map = new Map()
  for (const r of rows) {
    if (r.op !== 'upsert') continue
    const cur = map.get(r.id)
    if (!cur || r.rev > cur.rev || (r.rev === cur.rev && false)) map.set(r.id, r)
  }
  return map
}

/** 由条目生成新账本行（不修改 files.jsonl 等产物）。 */
export function updateLedger(prevRows, entries, { commit = '' } = {}) {
  const rows = [...prevRows]
  const prev = effectiveRows(prevRows)
  const nextIds = new Set(entries.map((e) => e.path))
  let added = 0
  let deleted = 0
  const push = (row) => { rows.push(row); added++ }
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const sig = sigOf(e)
    const p = prev.get(e.path)
    if (p && p.sig === sig && !p.deleted) continue
    push({
      op: 'upsert',
      id: e.path,
      rev: (p ? p.rev : 0) + 1,
      sig,
      commit: commit ? String(commit).slice(0, 12) : '',
      payload: { module: e.module, doc: e.doc ?? null, decls: (e.decls || []).length, exports: (e.exports || []).slice(0, 8).map((d) => d.name) },
    })
  }
  for (const [id, p] of [...prev.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (nextIds.has(id) || p.deleted) continue
    push({ op: 'upsert', id, rev: p.rev + 1, sig: sigOf({ path: id, deleted: true }), deleted: true, commit: commit ? String(commit).slice(0, 12) : '' })
    deleted++
  }
  return { rows, added, deleted }
}

/** 按 id 取历史（含 fold 标记）；确定性排序。 */
export function historyOf(rows, id) {
  return rows
    .filter((r) => r.id === id)
    .sort((a, b) => (a.op === b.op ? (a.rev || 0) - (b.rev || 0) : a.op === 'fold' ? -1 : 1))
}

/** 世代折叠：保留每 id 最近 keep 个 upsert，其余移入归档；返回新账本与归档行。 */
export function foldLedger(rows, { keep = 2, gen = 1 } = {}) {
  const byId = new Map()
  for (const r of rows) {
    if (r.op !== 'upsert') continue
    const arr = byId.get(r.id) || []
    arr.push(r)
    byId.set(r.id, arr)
  }
  const archived = []
  const kept = []
  const folds = []
  for (const id of [...byId.keys()].sort()) {
    const ups = byId.get(id).sort((a, b) => a.rev - b.rev)
    const cut = Math.max(0, ups.length - keep)
    archived.push(...ups.slice(0, cut))
    kept.push(...ups.slice(cut))
    if (cut > 0) folds.push({ id, revs: ups.slice(0, cut).map((r) => r.rev) })
  }
  // 只归档被搬走的 upsert；既有 fold 标记必须保留（否则 show --history 找不到旧归档）
  const archiveRows = [...archived]
  const archiveFile = path.posix.join('archive', `ledger.gen${gen}.jsonl`)
  const foldRows = folds.map((f) => ({
    op: 'fold',
    id: f.id,
    gen,
    revs: f.revs,
    archive_ref: { file: archiveFile, count: f.revs.length },
  }))
  const carried = rows.filter((r) => r.op === 'rekey' || r.op === 'fold')
  const nextRows = [...kept.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.rev - b.rev)), ...carried, ...foldRows]
  return { rows: nextRows, archiveRows, gen, archivedCount: archived.length, foldedIds: folds.length, archiveFile }
}

/** 读归档文件（相对 indexDir）；坏行忽略。 */
export async function loadArchive(indexDir, file) {
  try {
    const text = await fsp.readFile(path.join(indexDir, file), 'utf8')
    return { rows: parseLedger(text), exists: true, error: null }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { rows: [], exists: false, error: null }
    return { rows: [], exists: false, error: err && err.message ? err.message : String(err) }
  }
}

/**
 * 完整历史：当前账本 + 折叠归档（按 fold 行的 archive_ref 展开），按 rev 升序。
 * 返回 rows 每行附 source: 'ledger' | 'archive:<file>'。
 */
export async function historyWithArchive(indexDir, rows, id) {
  const merged = []
  const errors = []
  for (const r of historyOf(rows, id)) {
    if (r.op !== 'fold') { merged.push({ ...r, source: 'ledger' }); continue }
    const arch = await loadArchive(indexDir, r.archive_ref && r.archive_ref.file ? r.archive_ref.file : '')
    if (arch.error) errors.push(arch.error)
    for (const a of arch.rows) if (a.id === id && a.op === 'upsert') merged.push({ ...a, source: 'archive:' + (r.archive_ref?.file || '') })
    merged.push({ ...r, source: 'ledger' })
  }
  merged.sort((a, b) => (a.rev || 0) - (b.rev || 0) || (a.op < b.op ? -1 : 1))
  return { rows: merged, errors }
}

/** 读账本；不存在返回空。 */
export async function loadLedger(indexDir) {
  try {
    const text = await fsp.readFile(path.join(indexDir, 'ledger.jsonl'), 'utf8')
    return { rows: parseLedger(text), exists: true }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { rows: [], exists: false }
    throw err
  }
}

/** 写账本（原子替换）。 */
export async function saveLedger(indexDir, rows) {
  const p = path.join(indexDir, 'ledger.jsonl')
  const tmp = p + '.tmp'
  await fsp.writeFile(tmp, serializeLedger(rows), 'utf8')
  await fsp.rename(tmp, p)
  return rows.length
}
