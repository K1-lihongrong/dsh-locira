/**
 * 缓存安全仿真：用 fake ctx 跑一段多步会话，记录「C1 是否恒定 / 是否只追加 / 每步注入预算」。
 * 这不是真宿主，而是把缓存契约变成可重复、可存档的证据。
 */
import crypto from 'node:crypto'
import { createRuntime, C1_TEXT } from '../runtime/create.js'

const digest = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
const tok = (text) => Math.round(Buffer.byteLength(String(text), 'utf8') / 3.5)

function makeHarness() {
  const sections = []
  const listeners = {}
  let seq = 0
  const frozen = []
  const freeze = (m) => {
    const out = { ...m, content: Object.freeze([...(m.content || [])]) }
    frozen.push(out)
    return Object.freeze(out)
  }
  const ctx = {
    systemPrompt: { section(o) { sections.push(Object.freeze({ ...o })); return () => {} } },
    tools: { register() { return () => {} } },
    commands: { register() { return () => {} } },
    on(ev, fn) { (listeners[ev] ||= []).push(fn); return () => {} },
  }
  return {
    ctx, sections, listeners, frozen,
    createUserMessage(o) { return freeze({ ...o, id: 'sim-' + ++seq }) },
    defineTool: (o) => o,
  }
}

/**
 * @param {{config:object, steps?:number, reads?:string[]}} opts
 * reads: 每 2 步读一个文件（循环）
 */
export async function simulate({ config, turns = 1, stepsPerTurn, steps = 10, reads = ['src/config.js', 'src/server.js'], changes = [] } = {}) {
  const perTurn = stepsPerTurn || steps
  const totalTurns = turns
  const h = makeHarness()
  const runtime = createRuntime({ defineTool: h.defineTool, createUserMessage: h.createUserMessage })
  runtime.apply(h.ctx, { nudgeOncePerSession: false, ...config, inject: { nudgeOncePerSession: false, stepBudgetTokens: 900, ...(config.inject || {}) } })

  const log = []
  const stepTokens = []
  let readIdx = 0
  let flat = 0
  for (let turn = 1; turn <= totalTurns; turn++) {
  for (let step = 1; step <= perTurn; step++) {
    flat++
    for (const change of changes) {
      if (change.atStep === flat) await change.apply(config.indexDir)
    }
    const host = [{ id: 'host-' + flat, role: 'user', content: [{ type: 'text', text: 'turn ' + turn + ' step ' + step }] }]
    let decision = { kind: 'proceed', messages: host }
    for (const listener of h.listeners['agent/pre-step'] || []) {
      decision = await listener({ step, messages: decision.messages, agent: {} }, async () => decision)
    }
    const injected = decision.messages.slice(host.length)
    for (const m of injected) log.push({ turn, step, phase: 'pre-step', text: m.content[0].text })
    stepTokens.push(injected.reduce((a, m) => a + tok(m.content[0].text), 0))

    if (step % 2 === 0) {
      const exec = { name: 'read', args: { file_path: reads[readIdx++ % reads.length] } }
      let pd = { kind: 'accept' }
      for (const listener of h.listeners['tools/post-execute'] || []) {
        pd = await listener(exec, {}, async () => pd)
      }
      for (const m of pd.additionalContexts || []) {
        log.push({ turn, step, phase: 'post-execute', text: m.content[0].text })
        stepTokens[step - 1] += tok(m.content[0].text)
      }
    }
  }
  }

  // 前缀哈希链：第 k 步结束时 log 前 k 条文本的累积哈希
  const chain = []
  let acc = ''
  for (const entry of log) { acc += entry.text + '\u0000'; chain.push(digest(acc)) }
  const c1Hashes = [...new Set(h.sections.map((s) => digest(s.text)))]
  return {
    turns: totalTurns,
    stepsPerTurn: perTurn,
    c1: { count: h.sections.length, text: C1_TEXT, hashes: c1Hashes, stable: c1Hashes.length === 1 && h.sections[0]?.text === C1_TEXT },
    steps,
    injectedMessages: log.length,
    injectedTokens: log.reduce((a, e) => a + tok(e.text), 0),
    changeNotices: log.filter((e) => e.text.includes('已变化') || e.text.includes('索引已刷新')).length,
    maxStepTokens: Math.max(0, ...stepTokens),
    stepTokens,
    chain,
    log,
    deterministicKey: chain.join(','),
  }
}

/** 两次独立仿真的对比（一致性证据）。 */
export async function compareRuns(opts = {}) {
  const { reset, ...simOpts } = opts
  if (typeof reset === 'function') await reset()
  const a = await simulate(simOpts)
  if (typeof reset === 'function') await reset()
  const b = await simulate(simOpts)
  return {
    sameChain: a.chain.join(',') === b.chain.join(','),
    sameLog: JSON.stringify(a.log) === JSON.stringify(b.log),
    sameC1: a.c1.hashes.join(',') === b.c1.hashes.join(','),
    a,
    b,
  }
}
