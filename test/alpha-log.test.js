import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from '../scripts/alpha-log.mjs'

// 这些断言盯的是「会话日志 schema 变了但统计没跟上」——比如 PTC 会话里真实工具调用
// 记在 tool/ptc-dispatch 而不是 tool/call，漏了就会把试点数据记成「一次都没调用」。
const usage = (i, c, o) => ({ inputTokens: i, cacheReadTokens: c, outputTokens: o })

test('summarize: 普通会话按 tool/call 数工具调用', () => {
  const events = [
    { type: 'session', cwd: '/r' },
    { type: 'assistant/message', data: { usage: usage(100, 900, 10) } },
    { type: 'assistant/message', data: { usage: usage(50, 950, 5) } },
    { type: 'tool/call', seq: 1, data: { callId: 'a', name: 'read' } },
    { type: 'tool/call', seq: 2, data: { callId: 'b', name: 'locira_find' } },
    { type: 'system/message' },
  ]
  const m = summarize(events)
  assert.equal(m.steps, 2)
  assert.equal(m.toolCalls, 2)
  assert.equal(m.readCalls, 1)
  assert.equal(m.lociraCalls, 1)
  assert.equal(m.systemMessages, 1)
  assert.equal(m.inputTokens, 150)
  assert.equal(m.cacheReadTokens, 1850)
  assert.equal(m.totalPromptTokens, 2000)
  assert.equal(m.cacheRatio, 92.5)
  assert.equal(m.promptPerStep, 1000)
})

test('summarize: PTC 会话按 ptc-dispatch 数，run_code 不算动作，start/result 去重', () => {
  const events = [
    { type: 'assistant/message', data: { usage: usage(10, 990, 1) } },
    { type: 'tool/call', seq: 1, data: { callId: 'rc1', name: 'run_code' } },
    { type: 'tool/ptc-dispatch-start', seq: 2, data: { subCallId: 'rc1:ptc:1', name: 'read' } },
    { type: 'tool/ptc-dispatch', seq: 3, data: { subCallId: 'rc1:ptc:1', name: 'read' } },
    { type: 'tool/ptc-dispatch', seq: 4, data: { subCallId: 'rc1:ptc:2', name: 'locira_impact' } },
  ]
  const m = summarize(events)
  assert.equal(m.toolCalls, 2, 'run_code 不计入动作；同一次 read 的 start/result 只算一次')
  assert.equal(m.readCalls, 1)
  assert.equal(m.lociraCalls, 1)
})

test('summarize: 注入只认 [locira] 标记', () => {
  const events = [
    { type: 'user/message', content: 'hello' },
    { type: 'user/message', content: '[locira] 模块概览（V0）' },
    { type: 'agent/inbox/spliced', content: '[locira] 读后模块摘要' },
  ]
  assert.equal(summarize(events).injected, 2)
})
