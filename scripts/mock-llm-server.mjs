/** 本地 mock OpenAI-compatible LLM：第一次请求返回 locira_find 工具调用，第二次返回最终文本。 */
import http from 'node:http'

export function startMockLlm() {
  let calls = 0
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found')
      return
    }
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      let payload = {}
      try { payload = JSON.parse(body) } catch { /* ignore */ }
      calls++
      const msgs = Array.isArray(payload.messages) ? payload.messages : []
      const hasToolResult = msgs.some((m) => m.role === 'tool')
      const hasAssistant = msgs.some((m) => m.role === 'assistant')
      const stream = payload.stream !== false
      const id = 'chatcmpl-mock-' + calls
      const firstUser = msgs.find((m) => m.role === 'user')
      const firstUserText = firstUser ? (typeof firstUser.content === 'string' ? firstUser.content : (firstUser.content || []).map((c) => c.text || '').join(' ')) : ''
      const editMode = firstUserText.includes('[EDIT]')
      if (!hasToolResult && !hasAssistant) {
        const toolCall = editMode
          ? { index: 0, id: 'call_edit_1', type: 'function', function: { name: 'edit', arguments: JSON.stringify({ file_path: 'src/session.js', old_string: 'export function login(user) { return user }', new_string: "import { charge } from './pay.js'\nexport function login(user) { return charge(user) }" }) } }
          : { index: 0, id: 'call_locira_1', type: 'function', function: { name: 'locira_find', arguments: JSON.stringify({ query: 'login' }) } }
        if (stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
          const chunk = (delta, finish = null) => res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n')
          chunk({ role: 'assistant', content: '' })
          chunk({ tool_calls: [toolCall] })
          chunk({}, 'tool_calls')
          res.write('data: [DONE]\n\n')
          res.end()
        } else {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id, object: 'chat.completion', created: 0, model: 'mock-model', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [toolCall] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
        }
        return
      }
      const text = '已根据 locira_find 的结果说明：登录在 src/session.js。'
      if (stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        const chunk = (delta, finish = null) => res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n')
        chunk({ role: 'assistant', content: '' })
        chunk({ content: text })
        chunk({}, 'stop')
        res.write('data: [DONE]\n\n')
        res.end()
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id, object: 'chat.completion', created: 0, model: 'mock-model', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
      }
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, close: () => new Promise((r) => server.close(r)), get calls() { return calls } }))
  })
}
