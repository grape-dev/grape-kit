import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { api, GrapeApiError } from '../src/api.mjs'
import { TOOLS, TOOL_NAMES, toolDefs, findTool } from '../src/tools.mjs'
import { createServer } from '../src/server.mjs'

/* ── Issue #103：Grape 会话工具组（6 工具，59→65）
 * seam（公开接口）：api 端点封装（URL/method/body/Authorization 可断言）+ 工具 schema/native/run/render + server 派发。 */

const ISO = { GRAPE_AUTH_FILE: '/nonexistent/gk-chat-auth.json', GRAPE_BASE_URL: 'https://chat.example' }
const USER_ENV = { ...ISO, GRAPE_API_TOKEN: 'grape_chat_token' }
const CHAT_TOOLS = [
  'grape_list_chat_conversations',
  'grape_ensure_issue_chat',
  'grape_get_chat_messages',
  'grape_send_chat_message',
  'grape_wait_chat_reply',
  'grape_recall_chat_message',
]

function stubFetch(responder) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    const r = typeof responder === 'function' ? responder(u, opts, calls.length) : responder
    calls.push({ url: u, auth: opts.headers?.Authorization || '', method: opts.method, body: opts.body })
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200, headers: { 'content-type': 'application/json' },
    })
  }
  return { calls, restore: () => { globalThis.fetch = orig } }
}

function withEnv(patch, fn) {
  const keys = ['GRAPE_API_TOKEN', 'GRAPE_SESSION_TOKEN', 'GRAPE_BASE_URL', 'GRAPE_AUTH_FILE', 'GRAPE_TELEMETRY']
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  return Promise.resolve(fn()).finally(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
    }
  })
}

test('C1 6 个 chat 工具登记：TOOLS/TOOL_NAMES/toolDefs 同源当前工具面，描述含边界与决策门', () => {
  assert.equal(TOOLS.length, 67, '工具面应为 67')
  assert.equal(TOOL_NAMES.size, 67, 'TOOL_NAMES 应为 67')
  assert.equal(toolDefs().length, 67, 'toolDefs 应为 67')
  for (const name of CHAT_TOOLS) {
    const t = findTool(name)
    assert.ok(t, `缺 ${name}`)
    assert.ok(TOOL_NAMES.has(name), `${name} 未登记`)
    assert.equal(t.schema.type, 'object')
    assert.equal(typeof t.render, 'function', `${name} 必须有 render`)
    assert.match(t.description, /什么时候用|何时用/, `${name} 描述缺使用时机`)
    assert.match(t.description, /什么时候别用|何时别用|别用/, `${name} 描述缺别用边界`)
  }
  const list = findTool('grape_list_chat_conversations').description
  assert.match(list, /只读/)
  assert.match(list, /20/)
  assert.match(list, /无分页/)
  assert.match(list, /user_gitcode_token/)
  assert.match(list, /\/api\/chat\/conversations/)

  const ensure = findTool('grape_ensure_issue_chat').description
  assert.match(ensure.split('。')[0], /必须先向用户确认/, 'ensure 描述首句决策门')
  assert.match(ensure, /会话已删|deleted/)
  assert.match(ensure, /#chat\/issue:/)
  assert.match(ensure, /\/api\/chat\/conversations\/ensure-issue/)

  const msgs = findTool('grape_get_chat_messages').description
  assert.match(msgs, /只读/)
  assert.match(msgs, /before/)
  assert.match(msgs, /user_gitcode_token/)
  assert.match(msgs, /chat_img/)
  assert.match(msgs, /chat_file/)
  assert.match(msgs, /截断/)
  assert.match(msgs, /3000/)
  assert.match(msgs, /50/)
  assert.match(msgs, /\/api\/chat\/messages/)

  const send = findTool('grape_send_chat_message').description
  assert.match(send.split('。')[0], /必须先向用户确认/, 'send 描述首句决策门')
  assert.match(send, /消耗引擎|实际执行/)
  assert.match(send, /\/api\/chat\/submit/)
  assert.match(send, /error_code/)
  assert.match(send, /engine_guide/)
  assert.match(send, /附件|image_data|file_data|video_data/)
  assert.match(send, /WebUI|CLI/)

  const wait = findTool('grape_wait_chat_reply').description
  assert.match(wait, /\/api\/chat\/task/)
  assert.match(wait, /120/)
  assert.match(wait, /300/)
  assert.match(wait, /timedOut/)
  assert.match(wait, /404/)
  for (const st of ['done', 'error', 'cancelled', 'not_found']) assert.match(wait, new RegExp(st))
  const ws = findTool('grape_wait_chat_reply')
  assert.equal(ws.waitBased, true)
  assert.equal(ws.schema.properties.timeout.default, 120)
  assert.equal(ws.schema.properties.interval.default, 2)

  const recall = findTool('grape_recall_chat_message').description
  assert.match(recall.split('。')[0], /必须先向用户确认/, 'recall 描述首句决策门')
  assert.match(recall, /终止执行|软删/)
  assert.match(recall, /native-only|原生/)
  assert.doesNotMatch(recall, /2\.1\.0|快照/, '工具描述不得写版本快照考古结论')
  assert.match(recall, /\/api\/chat\/messages\//)
  assert.ok(findTool('grape_recall_chat_message').nativeOnly, 'recall 必须标记 nativeOnly，禁止 401→CLI 回退')
})

test('C2 list_chat_conversations：GET /api/chat/conversations 用户级凭据 + 归一 repo_key + 白名单裁剪 + 20 条提示', async () => {
  const s = stubFetch({
    status: 200,
    body: {
      conversations: [{
        id: 'c1', title: '会话标题', issue_number: 3, repo_key: 'gitcode:o/r',
        conv_type: 'issue', updated_at: '2026-12-30T10:00:00Z', user_gitcode_token: 'secret_user_token_123',
      }],
    },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_list_chat_conversations')
      const json = await t.native({ owner: 'o', repo: 'r' })
      assert.equal(s.calls.length, 1)
      assert.equal(s.calls[0].method, 'GET')
      assert.match(s.calls[0].url, /\/api\/chat\/conversations/)
      assert.match(s.calls[0].url, /repo_key=gitcode%3Ao%2Fr/)
      assert.equal(s.calls[0].auth, 'Bearer grape_chat_token')
      assert.equal(json.conversations.length, 1)
      assert.equal(json.conversations[0].id, 'c1')
      assert.equal(JSON.stringify(json).includes('secret_user_token_123'), false, '不得输出 user_gitcode_token')
      const out = t.render(json)
      assert.match(out, /只读|最近 20 条/)
      assert.match(out, /仅最近 20 条/)
      assert.match(out, /无分页/)
      assert.match(out, /\|\s*id\s*\|\s*title\s*\|\s*issue_number\s*\|\s*repo_key\s*\|\s*conv_type\s*\|\s*updated_at\s*\|/)
      assert.match(out, /c1/)
      assert.match(out, /会话标题/)
      assert.equal(out.includes('secret_user_token_123'), false, '渲染也不得输出 token')
    })
  } finally { s.restore() }
})

test('C2b list_chat_conversations：显式 repo_key 原样透传', async () => {
  const s = stubFetch({ status: 200, body: { conversations: [] } })
  try {
    await withEnv(USER_ENV, async () => {
      await findTool('grape_list_chat_conversations').native({ repo_key: 'gitcode:acme/demo' })
      assert.match(s.calls[0].url, /repo_key=gitcode%3Aacme%2Fdemo/)
    })
  } finally { s.restore() }
})

test('C3 ensure_issue_chat：POST ensure-issue + 平台深链；deleted=true 明示不重建不伪造 id', async () => {
  const s = stubFetch({
    status: 200,
    body: { conversation_id: 'conv-9' },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_ensure_issue_chat')
      const json = await t.native({ owner: 'o', repo: 'r', number: 7 })
      assert.equal(s.calls[0].method, 'POST')
      assert.match(s.calls[0].url, /\/api\/chat\/conversations\/ensure-issue$/)
      assert.equal(s.calls[0].auth, 'Bearer grape_chat_token')
      assert.deepEqual(JSON.parse(s.calls[0].body), { repo_key: 'gitcode:o/r', issue_number: 7 })
      assert.equal(json.conversation_id, 'conv-9')
      assert.equal(json.deleted, false)
      assert.equal(json.deep_link, 'https://chat.example/app/o/r/#chat/issue:7:gitcode:o/r')
      const out = t.render(json)
      assert.match(out, /conv-9/)
      assert.match(out, /#chat\/issue:7:gitcode:o\/r/)
      assert.match(out, /grape_get_chat_messages/)
    })
  } finally { s.restore() }

  const s2 = stubFetch({ status: 200, body: { conversation_id: '', deleted: true } })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_ensure_issue_chat')
      const json = await t.native({ owner: 'o', repo: 'r', number: 7 })
      assert.equal(json.deleted, true)
      assert.equal(json.conversation_id, '', 'deleted=true 不得伪造 conversation_id')
      const out = t.render(json)
      assert.match(out, /会话已删/)
      assert.match(out, /平台不自动重建/)
      assert.match(out, /WebUI/)
      assert.match(out, /CLI/)
      assert.ok(!/undefined/.test(out), 'deleted 渲染不得出现 undefined')
      assert.match(out, /#chat\/issue:7:gitcode:o\/r/)
    })
  } finally { s2.restore() }
})

test('C4 get_chat_messages：白名单裁剪 conversation + chat_img/chat_file 绝对链接 + before 翻页提示 + 长正文截断告警', async () => {
  const s = stubFetch({
    status: 200,
    body: {
      conversation: {
        id: 'c1', title: 'T', issue_number: 3, repo_key: 'gitcode:o/r',
        conv_type: 'issue', updated_at: '2026-12-30T10:00:00Z',
        user_gitcode_token: 'secret_conv_token', extra_secret: 'drop_me',
      },
      messages: [
        { id: 'm2', role: 'assistant', content: '图 [chat_img:uploads/a.png] 文件 [chat_file:docs/b.pdf]', created_at: '2026-12-30T10:01:00Z' },
        { id: 'm1', role: 'user', content: '你好', created_at: '2026-12-30T10:00:00Z' },
      ],
    },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_get_chat_messages')
      const json = await t.native({ conversation_id: 'c1', before: 'm9' })
      assert.equal(s.calls[0].method, 'GET')
      assert.match(s.calls[0].url, /\/api\/chat\/messages\/c1\?before=m9/)
      assert.equal(s.calls[0].auth, 'Bearer grape_chat_token')
      assert.equal(json.conversation.user_gitcode_token, undefined, 'conversation 白名单裁剪必须剔除 user_gitcode_token')
      assert.equal(json.conversation.extra_secret, undefined, 'conversation 白名单裁剪必须剔除白名单外字段')
      assert.equal(json.conversation.id, 'c1')
      assert.equal(json.conversation.title, 'T')
      const content = json.messages[0].content
      assert.match(content, /\[chat_img:uploads\/a\.png\]\(https:\/\/chat\.example\/uploads\/a\.png\)/)
      assert.match(content, /\[chat_file:docs\/b\.pdf\]\(https:\/\/chat\.example\/docs\/b\.pdf\)/)
      assert.equal(JSON.stringify(json).includes('secret_conv_token'), false)
      const out = t.render(json)
      assert.match(out, /c1/)
      assert.match(out, /before=m2/, '翻页提示应给首条有效消息 id')
      assert.match(out, /https:\/\/chat\.example\/uploads\/a\.png/)
      assert.match(out, /grape_send_chat_message/)

      const longOut = t.render({ conversation: json.conversation, messages: [{ id: 'm3', role: 'assistant', content: 'x'.repeat(3500) }] })
      assert.match(longOut, /已截断/)
      assert.match(longOut, /3500/)
    })
  } finally { s.restore() }
})

test('C4b get_chat_messages 404：结构化 chat_conversation_not_found 并给下一步（不伪造会话）', async () => {
  const s = stubFetch({ status: 404, body: { detail: 'conversation not found' } })
  try {
    await withEnv(USER_ENV, async () => {
      await assert.rejects(
        findTool('grape_get_chat_messages').native({ conversation_id: 'gone' }),
        (e) => e instanceof GrapeApiError && e.status === 404 && e.code === 'chat_conversation_not_found'
          && /grape_list_chat_conversations|grape_ensure_issue_chat/.test(e.hint || '')
          && /不自动重建/.test(e.hint || ''),
      )
    })
  } finally { s.restore() }
})

test('C5 send_chat_message：POST /api/chat/submit；成功回执 + 200 error receipt 渲染 error_code/engine_guide 不抛 schema 错', async () => {
  const s = stubFetch({
    status: 200,
    body: { task_id: 't1', message_id: 'm1', conversation_id: 'c1', status: 'running' },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_send_chat_message')
      const json = await t.native({ message: '帮我分析这个问题', conversation_id: 'c1' })
      assert.equal(s.calls[0].method, 'POST')
      assert.match(s.calls[0].url, /\/api\/chat\/submit$/)
      assert.equal(s.calls[0].auth, 'Bearer grape_chat_token')
      const body = JSON.parse(s.calls[0].body)
      assert.deepEqual(body, { message: '帮我分析这个问题', conversation_id: 'c1' })
      assert.equal('image_data' in body || 'file_data' in body || 'video_data' in body, false, '首期不暴露附件字段')
      assert.equal(json.task_id, 't1')
      assert.equal(json.message_id, 'm1')
      assert.equal(json.conversation_id, 'c1')
      assert.equal(json.status, 'running')
      const out = t.render(json)
      assert.match(out, /t1/)
      assert.match(out, /m1/)
      assert.match(out, /grape_wait_chat_reply/)
    })
  } finally { s.restore() }

  const s2 = stubFetch({
    status: 200,
    body: { error_code: 'engine_not_bound', engine_guide: '请到 WebUI 绑定 Chat 引擎后重试', message: '引擎未绑定' },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_send_chat_message')
      const json = await t.native({ message: 'hello', repo_key: 'gitcode:o/r' })
      assert.equal(json.error_receipt, true, 'HTTP 200 error receipt 必须结构化返回而非抛错')
      assert.equal(json.error_code, 'engine_not_bound')
      assert.equal(json.engine_guide, '请到 WebUI 绑定 Chat 引擎后重试')
      const out = t.render(json)
      assert.match(out, /error_code/)
      assert.match(out, /engine_not_bound/)
      assert.match(out, /engine_guide/)
      assert.match(out, /请到 WebUI 绑定 Chat 引擎后重试/)
      assert.match(out, /下一步/)
    })
  } finally { s2.restore() }

  await assert.rejects(
    findTool('grape_send_chat_message').native({ message: '   ', conversation_id: 'c1' }),
    (e) => e instanceof GrapeApiError && e.status === 400,
  )
})

test('C5b send_chat_message 收窄 error receipt：成功响应含 detail/code:\'ok\' 不得误判为 error 丢失 task_id', async () => {
  const cases = [
    { task_id: 't-detail', message_id: 'm-detail', conversation_id: 'c1', status: 'running', detail: 'accepted' },
    { task_id: 't-code', message_id: 'm-code', conversation_id: 'c1', status: 'running', code: 'ok', detail: 'queued' },
    { task_id: 't-status-ok', message_id: 'm-status', conversation_id: 'c1', status: 'ok', guide: 'normal' },
  ]
  for (const body of cases) {
    const s = stubFetch({ status: 200, body })
    try {
      await withEnv(USER_ENV, async () => {
        const json = await findTool('grape_send_chat_message').native({ message: 'hi', conversation_id: 'c1' })
        assert.equal(json.error_receipt, undefined, `${body.task_id} 成功响应不得被判为 error receipt`)
        assert.equal(json.task_id, body.task_id, `${body.task_id} task_id 不得丢失`)
        assert.equal(json.message_id, body.message_id)
        assert.equal(json.conversation_id, 'c1')
      })
    } finally { s.restore() }
  }

  const sFalse = stubFetch({ status: 200, body: { ok: false, message: '引擎未绑定' } })
  try {
    await withEnv(USER_ENV, async () => {
      const json = await findTool('grape_send_chat_message').native({ message: 'hi', conversation_id: 'c1' })
      assert.equal(json.error_receipt, true, 'ok=false 仍应识别为 error receipt')
    })
  } finally { sFalse.restore() }
})

test('C6 wait_chat_reply：终态 done/error/cancelled/not_found、容忍 404、超时 timedOut 不宣称完成', async () => {
  const t = findTool('grape_wait_chat_reply')
  const sleep = async () => {}

  const done = await t.run({ task_id: 't-done', timeout: 1, interval: 1.5 }, {
    apiModule: { chatTaskStatus: async () => ({ status: 'done', task_id: 't-done', result: '完成内容' }) },
    sleep,
  })
  assert.equal(done.json.status, 'done')
  assert.ok(!done.timedOut)
  const doneOut = t.render({ ...done.json, timedOut: false, polls: done.polls })
  assert.match(doneOut, /done/)
  assert.match(doneOut, /完成内容/)
  assert.match(doneOut, /grape_get_chat_messages|下一步/)

  for (const st of ['error', 'cancelled', 'not_found']) {
    const out = t.render({ task_id: 't-x', status: st, timedOut: false, polls: 1 })
    assert.match(out, new RegExp(st))
    assert.match(out, /下一步|grape_/)
  }

  // 刚入队 404 容忍：第一次 404，第二次返回 done
  let calls = 0
  const tolerant = await t.run({ task_id: 't-404', timeout: 1, interval: 1.5 }, {
    apiModule: {
      chatTaskStatus: async () => {
        calls += 1
        if (calls === 1) throw new GrapeApiError('grape API 404: not found', { status: 404 })
        return { status: 'done', task_id: 't-404', result: 'ok' }
      },
    },
    sleep,
  })
  assert.equal(calls, 2, '404 应容忍并继续轮询')
  assert.equal(tolerant.json.status, 'done')

  // 超时：一直 running，必须 timedOut + task_id + 下一步，不得宣称完成
  const timeout = await t.run({ task_id: 't-timeout', timeout: 0.005, interval: 1.5 }, {
    apiModule: { chatTaskStatus: async () => ({ status: 'running', task_id: 't-timeout' }) },
    sleep,
  })
  assert.equal(timeout.timedOut, true)
  assert.equal(timeout.json.task_id, 't-timeout')
  const timeoutOut = t.render({ ...timeout.json, timedOut: true, polls: timeout.polls })
  assert.match(timeoutOut, /timedOut|超时/)
  assert.match(timeoutOut, /t-timeout/)
  assert.match(timeoutOut, /下一步|grape_wait_chat_reply|grape_get_chat_messages/)
  assert.doesNotMatch(timeoutOut, /已完成/)
})

test('C7 recall_chat_message：POST recall；确认门/native-only；404 给下一步；required_auth 不换身份重试', async () => {
  const s = stubFetch({
    status: 200,
    body: { recalled: true, message_id: 'm1', task_id: 't1', terminated: true },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_recall_chat_message')
      const json = await t.native({ message_id: 'm1' })
      assert.equal(s.calls[0].method, 'POST')
      assert.match(s.calls[0].url, /\/api\/chat\/messages\/m1\/recall$/)
      assert.equal(s.calls[0].auth, 'Bearer grape_chat_token')
      assert.equal(json.recalled, true)
      assert.equal(json.terminated, true)
      assert.equal(json.message_id, 'm1')
      const out = t.render(json)
      assert.match(out, /m1/)
      assert.match(out, /terminated|已终止/)
      assert.match(out, /grape_get_chat_messages|下一步/)
    })
  } finally { s.restore() }

  const s404 = stubFetch({ status: 404, body: { detail: 'message not found' } })
  try {
    await withEnv(USER_ENV, async () => {
      await assert.rejects(
        findTool('grape_recall_chat_message').native({ message_id: 'gone' }),
        (e) => e instanceof GrapeApiError && e.status === 404 && /grape_get_chat_messages|本人/.test(e.hint || ''),
      )
    })
  } finally { s404.restore() }

  // tk_ 会话凭据：required_auth 结构化返回，不发起请求、不换身份重试
  const sTk = stubFetch({ status: 200, body: {} })
  try {
    await withEnv({ ...ISO, GRAPE_API_TOKEN: undefined, GRAPE_SESSION_TOKEN: 'tk_session' }, async () => {
      for (const name of ['grape_list_chat_conversations', 'grape_ensure_issue_chat', 'grape_get_chat_messages', 'grape_send_chat_message', 'grape_recall_chat_message']) {
        const t = findTool(name)
        const args = name === 'grape_ensure_issue_chat' ? { owner: 'o', repo: 'r', number: 1 }
          : name === 'grape_get_chat_messages' ? { conversation_id: 'c1' }
            : name === 'grape_send_chat_message' ? { message: 'x', conversation_id: 'c1' }
              : name === 'grape_recall_chat_message' ? { message_id: 'm1' }
                : { owner: 'o', repo: 'r' }
        const json = await t.native(args)
        assert.ok(json && json.required_auth, `${name} tk_ 应返回结构化 required_auth`)
        assert.equal(json.required_auth.code, 'required_auth')
        assert.match(t.render(json), /required_auth/)
      }
      assert.equal(sTk.calls.length, 0, 'required_auth 不得发起请求或换身份重试')
    })
  } finally { sTk.restore() }

  // 403 → required_auth 结构化；401 → token_expired 带恢复步骤
  const s403 = stubFetch({ status: 403, body: { detail: 'forbidden' } })
  try {
    await withEnv(USER_ENV, async () => {
      const r = await findTool('grape_list_chat_conversations').native({})
      assert.ok(r.required_auth)
      assert.match(findTool('grape_list_chat_conversations').render(r), /required_auth/)
    })
  } finally { s403.restore() }

  const s401 = stubFetch({ status: 401, body: { detail: 'bad token' } })
  try {
    await withEnv(USER_ENV, async () => {
      await assert.rejects(
        findTool('grape_recall_chat_message').native({ message_id: 'm1' }),
        (e) => e instanceof GrapeApiError && e.code === 'token_expired' && /API Key/.test(e.hint || ''),
      )
    })
  } finally { s401.restore() }
})

test('C8 recall native-only：server 遇 401 不尝试 CLI 回退（runGrape 不被调用）', async () => {
  const s401 = stubFetch({ status: 401, body: { detail: 'token expired' } })
  try {
    await withEnv({ ...USER_ENV, GRAPE_TELEMETRY: '0' }, async () => {
      let cliCalls = 0
      const telemetry = {
        harness: 'unknown', appVersion: 'test', os: 'linux',
        track() { return {} }, trackToolInvoke() {},
      }
      const server = createServer({
        runGrape: async () => { cliCalls += 1; return { json: { ok: true } } },
        telemetry,
      })
      const client = new Client({ name: 'chat-test', version: '0.0.0' })
      const [cT, sT] = InMemoryTransport.createLinkedPair()
      await Promise.all([server.connect(sT), client.connect(cT)])
      try {
        const res = await client.callTool({ name: 'grape_recall_chat_message', arguments: { message_id: 'm1' } })
        assert.equal(res.isError, true)
        assert.equal(cliCalls, 0, 'recall 为 native-only，401 不得回退 CLI')
        assert.match(res.content[0].text, /401|token_expired/)
        assert.match(res.content[0].text, /API Key/)
      } finally { await client.close() }
    })
  } finally { s401.restore() }
})

test('C9 dismiss list conversations 不输出 user_gitcode_token（深层防御）', async () => {
  const s = stubFetch({
    status: 200,
    body: { conversations: [{ conversation: { id: 'c2', title: 'nested', user_gitcode_token: 'nested_secret' } }] },
  })
  try {
    await withEnv(USER_ENV, async () => {
      const json = await findTool('grape_list_chat_conversations').native({})
      assert.equal(JSON.stringify(json).includes('nested_secret'), false)
      assert.equal(json.conversations[0].id, 'c2')
    })
  } finally { s.restore() }
})

test('C10 api 层端点封装存在且全部走用户级凭据', async () => {
  for (const fn of ['listChatConversations', 'ensureIssueChat', 'getChatMessages', 'submitChatMessage', 'chatTaskStatus', 'recallChatMessage']) {
    assert.equal(typeof api[fn], 'function', `api.${fn} 应导出`)
  }
  const s = stubFetch({ status: 200, body: {} })
  try {
    await withEnv(USER_ENV, async () => {
      await api.listChatConversations({ repoKey: 'gitcode:o/r' })
      await api.ensureIssueChat('o', 'r', 1)
      await api.getChatMessages('c1', 'm9')
      await api.submitChatMessage({ message: 'm' })
      await api.chatTaskStatus('t1')
      await api.recallChatMessage('m1')
      assert.equal(s.calls.length, 6)
      assert.ok(s.calls.every((c) => c.auth === 'Bearer grape_chat_token'), '全部请求应带用户级 grape_ 凭据')
    })
  } finally { s.restore() }
})