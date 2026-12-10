import test from 'node:test'
import assert from 'node:assert/strict'

let captured = null
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } } }
await import('../src/client.js')

const fakeReact = {
  createElement: (...args) => ({ args }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
}

test('client 半片：注册 composer chip 与 input 面板两个槽位条目', () => {
  assert.ok(captured && captured.id === 'dsh-locira')
  const mod = captured.factory((name) => { if (name === 'react') return fakeReact; throw new Error('unexpected ' + name) })
  assert.equal(mod.name, 'dsh-locira')
  assert.deepEqual(mod.inject, ['slots'])
  const entries = []
  mod.apply({ slots: { register(o) { entries.push(o); return () => {} } } })
  assert.equal(entries.length, 2)
  assert.equal(entries[0].name, 'conversation.composer.dock')
  assert.equal(entries[0].id, 'locira.status')
  assert.equal(entries[1].name, 'conversation.input.dock')
  assert.equal(entries[1].id, 'locira.detail')
})

test('client 一键初始化：通过 sessions.binding().session.prompt 发确定性指令', async () => {
  const mod = captured.factory((name) => { if (name === 'react') return fakeReact; throw new Error('unexpected ' + name) })
  const sent = []
  const ctx = {
    slots: { register() { return () => {} } },
    get(name) {
      if (name !== 'sessions') return undefined
      return { binding(id) { return { session: { sessionId: id, prompt(parts, mode) { sent.push({ parts, mode }); return Promise.resolve({ ok: true }) } } } } }
    },
  }
  mod.apply(ctx)
  assert.equal(mod.__test.requestInit(ctx, 'sess-1'), 'sent')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].mode, 'queue')
  assert.match(sent[0].parts[0].text, /locira_init/)
})

test('client 一键初始化：拿不到 sessions 服务时返回 unavailable', () => {
  const mod = captured.factory((name) => { if (name === 'react') return fakeReact; throw new Error('unexpected ' + name) })
  assert.equal(mod.__test.requestInit({ get() { return undefined } }, 's'), 'unavailable')
  assert.equal(mod.__test.requestInit(null, 's'), 'unavailable')
})
