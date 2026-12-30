import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { findTool, TOOL_NAMES } from '../src/tools.mjs'
import { createServer } from '../src/server.mjs'
import { api, GrapeApiError, hintFor } from '../src/api.mjs'
import { EVENT_CATALOG } from '../src/telemetry.mjs'
import {
  VOICE_KINDS,
  VOICE_APP_ID,
  VOICE_ORIGIN,
  DEFAULT_REPO_KEY,
  REDACTION_MARKER,
  sanitizeVoiceText,
  validateVoiceInput,
  prepareVoice,
  buildVoicePayload,
} from '../src/voice.mjs'

const ROOT = new URL('..', import.meta.url)
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8')

test('voice 校验：kind 枚举 / title 摘要 / description 原话 / repo_key 必须显式传（缺省拒绝）', () => {
  assert.deepEqual(VOICE_KINDS, ['complaint', 'wish', 'error_report'])
  assert.equal(VOICE_APP_ID, 'grape-kit')
  assert.equal(VOICE_ORIGIN, 'conversation')
  assert.equal(DEFAULT_REPO_KEY, 'gitcode:grape-dev/grape-kit')

  for (const kind of VOICE_KINDS) {
    const res = validateVoiceInput({
      title: `  ${kind} 摘要  `,
      description: '  grape 工具这次真的不太好用  ',
      kind,
      repo_key: DEFAULT_REPO_KEY,
    })
    assert.equal(res.ok, true, `${kind} 应通过校验`)
    assert.equal(res.value.title, `${kind} 摘要`)
    assert.equal(res.value.description, 'grape 工具这次真的不太好用')
    assert.equal(res.value.kind, kind)
    assert.equal(res.value.repo_key, DEFAULT_REPO_KEY)
    assert.equal(res.value.redacted.title, false)
    assert.equal(res.value.redacted.description, false)
  }

  const missingRepo = [
    { title: 't', description: 'd', kind: 'wish' },
    { title: 't', description: 'd', kind: 'wish', repo_key: '' },
    { title: 't', description: 'd', kind: 'wish', repo_key: '   ' },
    { title: 't', description: 'd', kind: 'wish', repo_key: null },
  ]
  for (const input of missingRepo) {
    const r = validateVoiceInput(input)
    assert.equal(r.ok, false)
    assert.equal(r.code, 'missing_repo_key')
    assert.equal(r.field, 'repo_key')
    assert.match(r.message, /repo_key/)
    assert.match(r.message, /app_id/)
  }

  for (const badRepo of ['not-a-repo', 'gitcode:onlyowner', 'gitcode:a/b/c', 'git code/a b', 'gitcode:a/b c']) {
    const r = validateVoiceInput({ title: 't', description: 'd', kind: 'wish', repo_key: badRepo })
    assert.equal(r.ok, false, `非法 repo_key 应拒绝：${badRepo}`)
    assert.equal(r.code, 'invalid_repo_key')
    assert.equal(r.field, 'repo_key')
  }

  for (const badKind of ['bug', 'suggestion', 'other', '']) {
    const r = validateVoiceInput({ title: 't', description: 'd', kind: badKind, repo_key: DEFAULT_REPO_KEY })
    assert.equal(r.ok, false)
    assert.equal(r.code, badKind === '' ? 'missing_kind' : 'invalid_kind')
    assert.equal(r.field, 'kind')
  }

  const missingKind = validateVoiceInput({ title: 't', description: 'd', repo_key: DEFAULT_REPO_KEY })
  assert.equal(missingKind.code, 'missing_kind')

  const noTitle = validateVoiceInput({ title: '  ', description: 'd', kind: 'wish', repo_key: DEFAULT_REPO_KEY })
  assert.equal(noTitle.code, 'missing_title')
  const longTitle = validateVoiceInput({
    title: '题'.repeat(201), description: 'd', kind: 'wish', repo_key: DEFAULT_REPO_KEY,
  })
  assert.equal(longTitle.code, 'title_too_long')
  const noDesc = validateVoiceInput({ title: 't', description: '\n\t ', kind: 'wish', repo_key: DEFAULT_REPO_KEY })
  assert.equal(noDesc.code, 'missing_description')
  const longDesc = validateVoiceInput({
    title: 't', description: '话'.repeat(2001), kind: 'wish', repo_key: DEFAULT_REPO_KEY,
  })
  assert.equal(longDesc.code, 'description_too_long')
})

test('voice 载荷：app_id/origin 固定、显式 repo_key、只含摘要与原话、无整段对话字段', () => {
  const prep = prepareVoice({
    title: '希望 grape 报错更清晰',
    description: '刚跑 grape wait_task 一直超时，能不能把下一步写清楚',
    kind: 'wish',
    repo_key: DEFAULT_REPO_KEY,
    app_id: 'grape-dsh',
    origin: 'manual_form',
  })
  assert.equal(prep.ok, true)
  const payload = buildVoicePayload(prep.value)
  assert.equal(payload.title, '希望 grape 报错更清晰')
  assert.equal(payload.description, '刚跑 grape wait_task 一直超时，能不能把下一步写清楚')
  assert.equal(payload.kind, 'wish')
  assert.equal(payload.app_id, 'grape-kit')
  assert.equal(payload.origin, 'conversation')
  assert.equal(payload.repo_key, DEFAULT_REPO_KEY)
  assert.equal(payload.feedback_kind, 'wish')
  assert.ok(['bug', 'suggestion', 'question', 'other'].includes(payload.category))
  for (const field of ['conversation', 'messages', 'history', 'transcript', 'full_conversation', 'content']) {
    assert.equal(Object.hasOwn(payload, field), false, `不得携带 ${field}`)
  }
  assert.equal(prep.payload.app_id, 'grape-kit')
  assert.equal(prep.payload.origin, 'conversation')
})

test('本地脱敏：token/邮箱/电话/路径/IP/私钥脱敏，普通吐槽保留原文', () => {
  const normal = 'grape 工具太慢，每次查状态都超时，希望能加快并给出明确下一步。'
  const untouched = sanitizeVoiceText(normal)
  assert.equal(untouched.changed, false)
  assert.equal(untouched.text, normal)

  const secretInput = [
    '吐槽：grape 报错时把 grape_abcdefghijk 和 tk_abcdefghijk 打出来了；',
    'Bearer abcdefghijk / sk-abcdefghijk / eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk',
    'password=hunter2 联系我 user@example.com 或 13800138000，',
    '内网 192.168.1.10，路径 /home/alice/secret.txt 与 C:\\Users\\alice\\secret.txt，',
    '-----BEGIN PRIVATE KEY-----\nMIIEabcdefghijk\n-----END PRIVATE KEY-----',
    '正常诉求保留：希望错误信息给下一步。',
  ].join(' ')

  const r = sanitizeVoiceText(secretInput)
  assert.equal(r.changed, true)
  for (const leaked of [
    'grape_abcdefghijk',
    'tk_abcdefghijk',
    'Bearer abcdefghijk',
    'sk-abcdefghijk',
    'eyJhbGciOiJIUzI1NiJ9',
    'hunter2',
    'user@example.com',
    '13800138000',
    '192.168.1.10',
    '/home/alice/secret.txt',
    'C:\\Users\\alice\\secret.txt',
    'MIIEabcdefghijk',
  ]) {
    assert.equal(r.text.includes(leaked), false, `敏感片段应脱敏：${leaked}`)
  }
  assert.ok(r.text.includes(REDACTION_MARKER))
  assert.ok(r.text.includes('正常诉求保留：希望错误信息给下一步。'))
  assert.equal(sanitizeVoiceText(r.text).changed, false, '脱敏应幂等')
  assert.equal(sanitizeVoiceText(r.text).text, r.text)

  const prep = prepareVoice({
    title: '联系 user@example.com 的吐槽',
    description: secretInput,
    kind: 'complaint',
    repo_key: DEFAULT_REPO_KEY,
  })
  assert.equal(prep.ok, true)
  assert.equal(prep.value.redacted.title, true)
  assert.equal(prep.value.redacted.description, true)
  assert.equal(prep.payload.title.includes('user@example.com'), false)
  assert.equal(prep.payload.description.includes('grape_abcdefghijk'), false)
})

test('grape_voice_capture：工具注册 / schema 必填 / 决策门写进描述', () => {
  assert.ok(TOOL_NAMES.has('grape_voice_capture'))
  assert.equal(TOOL_NAMES.size, 65)
  const tool = findTool('grape_voice_capture')
  assert.ok(tool)
  assert.deepEqual([...tool.schema.required].sort(), ['description', 'kind', 'repo_key', 'title'])
  assert.deepEqual(tool.schema.properties.kind.enum, VOICE_KINDS)
  assert.equal(tool.schema.properties.repo_key.default, DEFAULT_REPO_KEY)
  assert.equal(tool.schema.properties.confirm.type, 'boolean')
  assert.match(tool.description, /用户.*确认/)
  assert.match(tool.description, /不自动提交/)
  assert.match(tool.description, /\/api\/feedback/)
  assert.match(tool.description, /gitcode:grape-dev\/grape-kit/)
  assert.doesNotMatch(tool.description, /\/api\/track\/voice/)
})

test('预览不提交：confirm 缺省/false/非布尔 true 只返回预览并给出确认指引', async () => {
  const tool = findTool('grape_voice_capture')
  const calls = []
  const fakeApi = { feedbackSubmit: async (p) => { calls.push(p); return { id: 9, status: 'open' } } }
  const base = {
    title: 'grape 流水线状态看不清',
    description: '刚才 grape_get_task_status 只报 running，希望能告诉我在等什么',
    kind: 'wish',
    repo_key: DEFAULT_REPO_KEY,
  }
  for (const extra of [{}, { confirm: false }, { confirm: 'true' }, { confirm: 1 }]) {
    const r = await tool.run({ ...base, ...extra }, { apiModule: fakeApi })
    assert.equal(r.stage, 'preview')
    assert.equal(r.submitted, false)
    assert.equal(r.needs_confirmation, true)
    assert.equal(r.payload.app_id, 'grape-kit')
    assert.equal(r.payload.origin, 'conversation')
    const text = tool.render(r)
    assert.match(text, /尚未提交/)
    assert.match(text, /用户.*确认/)
    assert.match(text, /confirm=true/)
    assert.match(text, /app_id.*grape-kit/)
    assert.match(text, /origin.*conversation/)
    assert.match(text, /gitcode:grape-dev\/grape-kit/)
    assert.match(text, /不存整段对话|只保存摘要|仅摘要/)
  }
  assert.equal(calls.length, 0, '未确认时不得调用提交接口')
})

test('用户确认后才提交：载荷字段正确、本地脱敏、回执与下一步，不重复/不自动', async () => {
  const tool = findTool('grape_voice_capture')
  const calls = []
  let receipt = { id: 77, status: 'open', message: '已提交，正在建单' }
  const fakeApi = { feedbackSubmit: async (p) => { calls.push(p); return receipt } }
  const input = {
    title: 'grape 报错文案像天书',
    description: '我吐槽：grape 报错把 grape_secret_token_999 和 user@example.com 都打出来了，完全看不懂下一步。',
    kind: 'complaint',
    repo_key: DEFAULT_REPO_KEY,
    confirm: true,
  }
  const r = await tool.run(input, { apiModule: fakeApi })
  assert.equal(calls.length, 1)
  const payload = calls[0]
  assert.equal(payload.title, input.title)
  assert.equal(payload.kind, 'complaint')
  assert.equal(payload.app_id, 'grape-kit')
  assert.equal(payload.origin, 'conversation')
  assert.equal(payload.repo_key, DEFAULT_REPO_KEY)
  assert.equal(payload.description.includes('grape_secret_token_999'), false)
  assert.equal(payload.description.includes('user@example.com'), false)
  assert.ok(payload.description.includes(REDACTION_MARKER))
  assert.ok(payload.description.includes('完全看不懂下一步'))
  assert.equal(r.stage, 'submitted')
  assert.equal(r.submitted, true)
  assert.equal(String(r.id), '77')
  const text = tool.render(r)
  assert.match(text, /已提交/)
  assert.match(text, /77/)
  assert.match(text, /\/api\/feedback\/mine|我的反馈/)
  assert.match(text, /5 分钟|异步/)
  assert.doesNotMatch(text, /grape_secret_token_999|user@example\.com/)
})

test('提交失败与未证实：缺 repo_key 拒绝、API 错误带下一步、无编号不伪造成功', async () => {
  const tool = findTool('grape_voice_capture')
  let calls = 0
  const fakeApi = { feedbackSubmit: async () => { calls += 1; return { id: 1, status: 'open' } } }

  const missing = await tool.run({
    title: 't', description: 'd', kind: 'wish', confirm: true,
  }, { apiModule: fakeApi })
  assert.equal(missing.stage, 'invalid')
  assert.equal(missing.submitted, false)
  assert.equal(missing.code, 'missing_repo_key')
  assert.equal(calls, 0)
  const missingText = tool.render(missing)
  assert.match(missingText, /repo_key/)
  assert.match(missingText, /gitcode:grape-dev\/grape-kit/)
  assert.match(missingText, /下一步/)

  const badKind = await tool.run({
    title: 't', description: 'd', kind: 'other', repo_key: DEFAULT_REPO_KEY, confirm: true,
  }, { apiModule: fakeApi })
  assert.equal(badKind.stage, 'invalid')
  assert.equal(badKind.code, 'invalid_kind')
  assert.equal(calls, 0)

  const boom = new GrapeApiError('grape API 400: voice repo_key required', { status: 400 })
  await assert.rejects(() => tool.run({
    title: 't', description: 'd', kind: 'wish', repo_key: DEFAULT_REPO_KEY, confirm: true,
  }, { apiModule: { feedbackSubmit: async () => { throw boom } } }), /grape API 400/)
  assert.match(hintFor(400, { path: '/api/feedback', detail: 'voice repo_key required', baseUrl: 'https://x.test' }), /repo_key/)
  assert.match(hintFor(422, { path: '/api/feedback', detail: 'validation', baseUrl: 'https://x.test' }), /repo_key/)
  assert.match(hintFor(429, { path: '/api/feedback', detail: 'too many', baseUrl: 'https://x.test' }), /稍后|频繁/)

  const failed = await tool.run({
    title: 't', description: 'd', kind: 'wish', repo_key: DEFAULT_REPO_KEY, confirm: true,
  }, { apiModule: { feedbackSubmit: async () => ({ error: 'upstream error' }) } })
  assert.equal(failed.stage, 'failed')
  assert.equal(failed.submitted, false)
  assert.match(tool.render(failed), /upstream error/)

  const unverified = await tool.run({
    title: 't', description: 'd', kind: 'wish', repo_key: DEFAULT_REPO_KEY, confirm: true,
  }, { apiModule: { feedbackSubmit: async () => ({ status: 'open' }) } })
  assert.equal(unverified.stage, 'unverified')
  assert.equal(unverified.verified, false)
  const unvText = tool.render(unverified)
  assert.match(unvText, /未拿到|未返回|缺少反馈编号/)
  assert.match(unvText, /不要重复提交|勿重复提交/)
})

test('api.feedbackSubmit：POST /api/feedback（非 track/voice），凭据走 Bearer', async () => {
  const savedFetch = globalThis.fetch
  const savedEnv = {
    token: process.env.GRAPE_API_TOKEN,
    base: process.env.GRAPE_BASE_URL,
    auth: process.env.GRAPE_AUTH_FILE,
    once: process.env.GRAPE_API_TOKEN_ONCE,
  }
  let captured = null
  process.env.GRAPE_API_TOKEN = 'grape_fake_voice_test_token_000'
  process.env.GRAPE_BASE_URL = 'https://voice.test'
  process.env.GRAPE_AUTH_FILE = '/nonexistent/grape-kit-voice-test-auth.json'
  delete process.env.GRAPE_API_TOKEN_ONCE
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) }
    return { ok: true, status: 200, async text() { return JSON.stringify({ id: 55, status: 'open' }) } }
  }
  try {
    const payload = {
      title: '摘要', description: '用户原话', kind: 'wish',
      app_id: 'grape-kit', origin: 'conversation', repo_key: DEFAULT_REPO_KEY,
    }
    const res = await api.feedbackSubmit(payload)
    assert.equal(res.id, 55)
    assert.ok(captured.url.endsWith('/api/feedback'))
    assert.doesNotMatch(captured.url, /track\/voice/)
    assert.equal(captured.method, 'POST')
    assert.equal(captured.headers.Authorization, 'Bearer grape_fake_voice_test_token_000')
    assert.deepEqual(captured.body, payload)
  } finally {
    globalThis.fetch = savedFetch
    for (const [k, v] of [
      ['GRAPE_API_TOKEN', savedEnv.token],
      ['GRAPE_BASE_URL', savedEnv.base],
      ['GRAPE_AUTH_FILE', savedEnv.auth],
      ['GRAPE_API_TOKEN_ONCE', savedEnv.once],
    ]) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

test('skill 规则/触发说明：吐槽 grape 时触发 grape_voice_capture，用户确认才提交', () => {
  for (const rel of [
    'skills/grape-remote/SKILL.md',
    'integrations/atomcode/plugins/grape-kit/skills/grape-remote/SKILL.md',
  ]) {
    const md = read(rel)
    const front = md.split('---').slice(1, 3).join('---')
    assert.match(front, /grape_voice_capture|吐槽|声音|complaint/i, `${rel} frontmatter 应包含声音触发说明`)
    assert.match(md, /grape_voice_capture/, `${rel} 应给出工具规则`)
    assert.match(md, /complaint/, `${rel} 应列出 complaint`)
    assert.match(md, /wish/, `${rel} 应列出 wish`)
    assert.match(md, /error_report/, `${rel} 应列出 error_report`)
    assert.match(md, /app_id=grape-kit/)
    assert.match(md, /origin=conversation/)
    assert.match(md, /repo_key/)
    assert.match(md, /gitcode:grape-dev\/grape-kit/)
    assert.match(md, /confirm=true/)
    assert.match(md, /用户.*确认/)
    assert.match(md, /不自动提交|不得自动提交/)
    assert.match(md, /不存整段对话|不保存整段对话|不要.*整段对话/)
    assert.doesNotMatch(md, /\/api\/track\/voice/, `${rel} 不得再引导使用 track/voice`)
  }
})

test('voice telemetry 下线：kit.voice.submit 目录与发射 API 移除，其它遥测事件保留', async () => {
  const mod = await import('../src/telemetry.mjs')
  assert.deepEqual(
    Object.keys(EVENT_CATALOG).sort(),
    ['kit.session.start', 'kit.tool.burst', 'kit.tool.invoke', 'sys.heartbeat'],
  )
  assert.equal(Object.hasOwn(EVENT_CATALOG, 'kit.voice.submit'), false)
  assert.equal('trackVoiceSubmit' in mod, false)
  assert.equal('VOICE_KIND_VALUES' in mod, false)
  assert.doesNotMatch(read('src/telemetry.mjs'), /trackVoiceSubmit|kit\.voice\.submit/)
  assert.doesNotMatch(read('src/voice.mjs'), /\/api\/track\/voice/)
  assert.doesNotMatch(read('src/tools.mjs'), /\/api\/track\/voice/)
})

test('MCP 端到端：tools/list 可见、预览零提交、确认后提交、工具遥测不含 voice 正文', async () => {
  const calls = []
  const fakeApi = { feedbackSubmit: async (p) => { calls.push(p); return { id: 88, status: 'open' } } }
  const invokes = []
  const telemetry = {
    harness: 'unknown',
    appVersion: 'test',
    os: 'linux',
    track() { return {} },
    trackToolInvoke(info) { invokes.push(info) },
  }
  const server = createServer({ apiModule: fakeApi, telemetry })
  const client = new Client({ name: 'voice-test', version: '0.0.0' })
  const [cT, sT] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(sT), client.connect(cT)])
  try {
    const { tools } = await client.listTools()
    assert.ok(tools.some((t) => t.name === 'grape_voice_capture'), 'tools/list 应暴露 grape_voice_capture')
    const secretText = '我吐槽 grape 报错把 grape_secret_token_abc123 打出来了，用户原话'
    const preview = await client.callTool({
      name: 'grape_voice_capture',
      arguments: { title: '报错泄露 token', description: secretText, kind: 'complaint', repo_key: DEFAULT_REPO_KEY },
    })
    assert.equal(preview.isError, undefined)
    assert.match(preview.content[0].text, /尚未提交/)
    assert.equal(preview.content[0].text.includes('grape_secret_token_abc123'), false)
    assert.equal(calls.length, 0, 'MCP 预览不得触发提交')

    const submitted = await client.callTool({
      name: 'grape_voice_capture',
      arguments: {
        title: '报错泄露 token', description: secretText, kind: 'complaint',
        repo_key: DEFAULT_REPO_KEY, confirm: true,
      },
    })
    assert.equal(submitted.isError, undefined)
    assert.match(submitted.content[0].text, /88/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].app_id, 'grape-kit')
    assert.equal(calls[0].origin, 'conversation')
    assert.equal(calls[0].description.includes('grape_secret_token_abc123'), false)

    const sawVoiceInvoke = invokes.find((i) => i.name === 'grape_voice_capture')
    assert.ok(sawVoiceInvoke, 'CallTool 咽喉应记录 kit.tool.invoke')
    assert.equal(JSON.stringify(invokes).includes('grape_secret_token_abc123'), false)
    assert.equal(JSON.stringify(invokes).includes('用户原话'), false)
  } finally {
    await client.close()
  }
})

test(`README 双语（当前 ${TOOL_NAMES.size} 工具）与 CHANGELOG 0.6.1-next.1（58→59）声音方案披露`, () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.ok(md.includes(`${TOOL_NAMES.size} tools`) || md.includes(`${TOOL_NAMES.size} 工具`), `${name} 工具数应同步为当前注册数 ${TOOL_NAMES.size}`)
    assert.match(md, /grape_voice_capture/, `${name} 应说明 grape_voice_capture`)
    assert.match(md, /\/api\/feedback/, `${name} 应说明走 /api/feedback`)
    assert.match(md, /app_id=grape-kit/, `${name} 应说明 app_id=grape-kit`)
    assert.match(md, /origin=conversation/, `${name} 应说明 origin=conversation`)
    assert.match(md, /repo_key/, `${name} 应说明显式 repo_key`)
    assert.match(md, /gitcode:grape-dev\/grape-kit/, `${name} 应给出默认目标仓`)
    assert.match(md, /不自动提交|never auto-submit/i, `${name} 应说明不自动提交`)
    assert.match(md, /用户.*确认|user confirm/i, `${name} 应说明用户确认才提交`)
  }
  const changelog = read('CHANGELOG.md')
  const at = changelog.search(/^## 0\.6\.1-next\.1 \(2026-12-28\)$/m)
  assert.ok(at >= 0)
  const next = changelog.slice(at + 1).search(/^## /m)
  const body = next === -1 ? changelog.slice(at) : changelog.slice(at, at + 1 + next)
  assert.match(body, /grape_voice_capture/)
  assert.match(body, /58\s*→\s*59|59 工具/)
  assert.match(body, /\/api\/feedback/)
  assert.match(body, /不自动提交/)
  assert.match(body, /kit\.voice\.submit|track\/voice/)
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.version, '0.6.1-next.1', '本版 bump 为 0.6.1-next.1 next 通道候选版')
})