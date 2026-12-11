import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../src/runtime/create.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** 实际注册的能力：工具名 + 命令名。 */
function registered() {
  const tools = []
  const commands = []
  const ctx = {
    systemPrompt: { section() {} },
    tools: { register(d) { tools.push(d.name) } },
    commands: { register(d) { commands.push(d.name) } },
    on() { return () => {} },
    get() { return null },
  }
  createRuntime({ defineTool: (o) => o, createUserMessage: (o) => o }).apply(ctx, {})
  return { tools, commands }
}

/** 参与能力清单校验的文档（README + docs + 面向 Agent 的 Skill）。 */
function docFiles() {
  const docs = fs.readdirSync(path.join(ROOT, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => 'docs/' + name)
  return ['README.md', 'skills/locira/SKILL.md', ...docs]
    .filter((rel) => fs.existsSync(path.join(ROOT, rel)))
}

/** src/ 下所有 JS 源码（用于确认 env 真的被读取）。 */
function sourceText() {
  const out = []
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const child = rel + '/' + ent.name
      if (ent.isDirectory()) walk(child)
      else if (child.endsWith('.js')) out.push(read(child))
    }
  }
  walk('src')
  return out.join('\n')
}

test('能力清单：文档提到的每个 locira_* 工具都必须真实注册', () => {
  const { tools } = registered()
  const known = new Set(tools)
  const missing = new Set()
  for (const rel of docFiles()) {
    for (const match of read(rel).matchAll(/\blocira_[a-z][a-z0-9_]*\b/g)) {
      if (!known.has(match[0])) missing.add(rel + ' → ' + match[0])
    }
  }
  assert.deepEqual([...missing], [], '文档引用了不存在的工具（会诱导 Agent 调失败）')
})

test('能力清单：文档提到的每个 LOCIRA_* 环境变量都必须在源码里被读取', () => {
  const source = sourceText()
  const missing = new Set()
  for (const rel of docFiles()) {
    for (const match of read(rel).matchAll(/\bLOCIRA_[A-Z][A-Z0-9_]*\b/g)) {
      if (!source.includes('process.env.' + match[0])) missing.add(rel + ' → ' + match[0])
    }
  }
  assert.deepEqual([...missing], [], '文档承诺了未实现的环境变量（假总闸/假开关）')
})

test('能力清单：autoRefresh 文档与实现一致（不承诺自动写盘）', () => {
  const config = read('docs/CONFIG-zh.md')
  assert.ok(config.includes('预留'), 'CONFIG-zh 应说明 autoRefresh 是预留')
  assert.ok(!config.includes('2s 去抖'), 'CONFIG-zh 不应再写未实现的去抖行为')
  const source = read('src/config.js')
  assert.ok(/autoRefresh: 'manual'/.test(source), '默认应为 manual（不自动写盘）')
})

test('能力清单：SKILL 与插件注册一致（工具名集合）', () => {
  const { tools } = registered()
  const skill = read('skills/locira/SKILL.md')
  for (const tool of tools) assert.ok(skill.includes(tool), 'SKILL 未提及真实工具 ' + tool)
  // 旧版曾把 show/impact/check 写成工具名；它们只能以命令形式出现。
  assert.ok(!/locira_(show|impact|check)/.test(skill), 'SKILL 不应把 show/impact/check 写成工具')
})
