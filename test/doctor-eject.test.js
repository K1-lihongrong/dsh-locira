import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../src/engine/build.js'
import { runDoctor } from '../src/engine/doctor.js'
import { ejectArtifacts } from '../src/engine/eject.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'doctor-test')
const OUT = path.join(ROOT, '.locira')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src'), { recursive: true })
  fs.mkdirSync(path.join(ROOT, '.dsh', 'skills', 'locira'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/a.js'), 'export function alpha() { return 1 }\n')
  fs.writeFileSync(path.join(ROOT, '.dsh/skills/locira/SKILL.md'), '# locira\n')
}

test('doctor passes on a healthy index', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const report = await runDoctor(OUT)
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)))
  assert.ok(report.checks.some((c) => c.name.includes('digest 匹配') && c.ok))
})

test('doctor detects tampered files.jsonl', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  fs.appendFileSync(path.join(OUT, 'files.jsonl'), JSON.stringify({ path: 'tampered.js' }) + '\n')
  const report = await runDoctor(OUT)
  assert.equal(report.ok, false)
  assert.ok(report.checks.some((c) => !c.ok && c.name.includes('digest')))
})

test('doctor detects tampered context.md', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  fs.appendFileSync(path.join(OUT, 'context.md'), '\n<!-- tampered -->\n')
  const report = await runDoctor(OUT)
  assert.equal(report.ok, false)
  assert.ok(report.checks.some((c) => !c.ok && c.name.includes('context.md')))
})

test('eject is dry-run by default and removes nothing', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const r = await ejectArtifacts({ root: ROOT, indexDir: OUT, confirm: false })
  assert.equal(r.confirmed, false)
  assert.ok(r.wouldRemove.some((p) => p.endsWith('.locira')))
  assert.ok(r.wouldRemove.some((p) => p.includes('skills')))
  assert.ok(fs.existsSync(OUT))
})

test('eject --yes backs up and removes index and project skill', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const r = await ejectArtifacts({ root: ROOT, indexDir: OUT, confirm: true })
  assert.equal(r.confirmed, true)
  assert.ok(r.backup && fs.existsSync(r.backup), 'backup should exist')
  assert.ok(fs.existsSync(path.join(r.backup, 'files.jsonl')))
  assert.equal(fs.existsSync(OUT), false)
  assert.equal(fs.existsSync(path.join(ROOT, '.dsh', 'skills', 'locira')), false)
})
