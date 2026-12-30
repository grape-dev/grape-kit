import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  REDACT_KEYS,
  REDACT_VALUE_PATTERNS,
  MAX_PROPS,
  MAX_VALUE_LEN,
  MAX_APP_VERSION_LEN,
  QUEUE_MAX,
  EVENT_CATALOG,
  HARNESSES,
  TOOL_CATEGORIES,
  TOOL_SEMANTICS,
  VOICE_CAPTURE_KINDS,
  VOICE_CAPTURE_OUTCOMES,
  sanitizeProps,
  validateRepoRef,
  extractRepoRef,
  detectHarness,
  isTelemetryDisabled,
  readOrCreateInstallId,
  trackInstallIdPath,
  createTelemetry,
  trackSessionStart,
  __resetSessionStartForTests,
} from '../src/telemetry.mjs'
import { TOOL_NAMES } from '../src/tools.mjs'
import { createServer } from '../src/server.mjs'
import { api, GrapeApiError } from '../src/api.mjs'
import { GrapeCliError } from '../src/cli.mjs'

function tmpHome() {
  return mkdtempSync(join(tmpdir(), 'grape-kit-telemetry-'))
}

function baseEnv(extra = {}) {
  const home = tmpHome()
  return {
    HOME: home,
    GRAPE_HOME: join(home, '.grape'),
    GRAPE_BASE_URL: 'http://127.0.0.1:9',
    ...extra,
  }
}

function fakeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
    const call = { url: String(url), init, headers: init?.headers || {}, body }
    calls.push(call)
    return handler(call, calls.length)
  }
  return { calls, fetchImpl }
}

function ok202() {
  return { ok: true, status: 202, async json() { return { accepted: 1 } } }
}

async function pair(deps) {
  const savedAuth = process.env.GRAPE_AUTH_FILE
  const savedTok = process.env.GRAPE_API_TOKEN
  process.env.GRAPE_AUTH_FILE = '/nonexistent/grape-kit-test-auth.json'
  delete process.env.GRAPE_API_TOKEN
  const server = createServer(deps)
  const client = new Client({ name: 'test-client', version: '0.0.1' })
  const [cT, sT] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(sT), client.connect(cT)])
  const origClose = client.close.bind(client)
  client.close = async () => {
    try { await origClose() } finally {
      if (savedAuth) process.env.GRAPE_AUTH_FILE = savedAuth
      else delete process.env.GRAPE_AUTH_FILE
      if (savedTok) process.env.GRAPE_API_TOKEN = savedTok
      else delete process.env.GRAPE_API_TOKEN
    }
  }
  return client
}

async function withNative(method, impl, fn) {
  const orig = api[method]
  api[method] = impl
  try { return await fn() } finally { api[method] = orig }
}

test('组1 脱敏：键/值黑名单、嵌套整键丢弃、>20 拒收、>128 截断、>2KB 拒收', () => {
  assert.equal(REDACT_KEYS.length, 22)
  assert.equal(REDACT_VALUE_PATTERNS.length, 10)
  for (const key of REDACT_KEYS) {
    const r = sanitizeProps({ [key]: 'plain-value' })
    assert.equal(r.props[key], '[redacted]', `键黑名单应替换 ${key}`)
  }
  const badValues = [
    'grape_abcdefghijk',
    'tko_abcdefghijk',
    'rta_abcdefghijk',
    'tk_abcdefghijk',
    'Bearer abcdefghijk',
    'sk-abcdefghijk',
    '-----BEGIN RSA PRIVATE KEY-----',
    'C:\\Users\\bob\\secret.txt',
    '\\\\server\\share\\secret.txt',
    '/home/bob/secret.txt',
    '/Users/bob/secret.txt',
  ]
  for (const v of badValues) {
    assert.equal(sanitizeProps({ safe: v }).props.safe, '[redacted]', `值形态应脱敏：${v}`)
  }
  const nested = sanitizeProps({ obj: { a: 1 }, arr: [1, 2], ok: 'v' })
  assert.deepEqual(nested.props, { ok: 'v' })

  const many = {}
  for (let i = 0; i < MAX_PROPS + 1; i++) many[`k${i}`] = 'v'
  assert.equal(sanitizeProps(many).rejected, true)

  const long = 'x'.repeat(MAX_VALUE_LEN + 50)
  const trunc = sanitizeProps({ note: long }).props.note
  assert.equal(trunc.length, MAX_VALUE_LEN)

  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const big = {}
  for (let i = 0; i < 20; i++) big[`p${i}`] = 'x'.repeat(120)
  assert.equal(tr.track('kit.tool.invoke', big), null)
  assert.equal(tr.getStats().dropped, 1)

  for (const name of TOOL_NAMES) {
    assert.equal(sanitizeProps({ tool: name }).props.tool, name, `真实工具名零误伤：${name}`)
    const sem = TOOL_SEMANTICS[name]
    assert.ok(sem, `工具语义映射应覆盖 ${name}`)
    assert.ok(TOOL_CATEGORIES.includes(sem.category), `${name} category 应属枚举：${sem.category}`)
    assert.equal(typeof sem.write, 'boolean', `${name} write 应为 boolean`)
    assert.equal(typeof sem.handoff, 'boolean', `${name} handoff 应为 boolean`)
  }
  assert.ok(TOOL_CATEGORIES.includes('voice'), 'category 枚举应含 voice')
  assert.deepEqual(TOOL_SEMANTICS.grape_trigger_pipeline, { category: 'pipeline', write: true, handoff: true })
  assert.deepEqual(TOOL_SEMANTICS.grape_list_issues, { category: 'issue', write: false, handoff: false })
  assert.deepEqual(TOOL_SEMANTICS.grape_voice_mine, { category: 'voice', write: false, handoff: false })
  assert.deepEqual(TOOL_SEMANTICS.grape_voice_retract, { category: 'voice', write: true, handoff: false })
  assert.deepEqual(TOOL_SEMANTICS.grape_upload_skill, { category: 'skill', write: true, handoff: false })
  assert.deepEqual(TOOL_SEMANTICS.grape_takeover_finish, { category: 'pipeline', write: true, handoff: true })
  for (const [name, def] of Object.entries(EVENT_CATALOG)) {
    assert.ok(def.schema, `${name} 目录应携带 schema`)
    for (const field of def.props) {
      assert.ok(def.schema[field], `${name}.${field} 应登记 schema`)
      assert.equal(typeof def.schema[field].type, 'string')
    }
    for (const [field, rule] of Object.entries(def.schema)) {
      assert.ok(def.props.includes(field), `${name} schema 字段应在 props 白名单内：${field}`)
      if (rule.type === 'enum') {
        assert.ok(Array.isArray(rule.values) && rule.values.length > 0)
        for (const value of rule.values) {
          assert.equal(sanitizeProps({ safe: value }).props.safe, value, `目录枚举值零误伤：${value}`)
        }
      }
      if (rule.type === 'string') assert.ok(Number.isFinite(rule.maxLen) && rule.maxLen > 0)
    }
  }
  assert.equal(EVENT_CATALOG['kit.session.start'].schema.app_version.maxLen, MAX_APP_VERSION_LEN)
  assert.ok(MAX_APP_VERSION_LEN <= 16)
  assert.deepEqual(EVENT_CATALOG['kit.session.start'].schema.harness.values, HARNESSES)
  assert.ok(EVENT_CATALOG['kit.tool.invoke'].props.includes('harness'), 'kit.tool.invoke props 应声明 harness')
  assert.ok(EVENT_CATALOG['kit.tool.invoke'].props.includes('app_version'), 'kit.tool.invoke props 应声明 app_version')
  assert.deepEqual(
    EVENT_CATALOG['kit.tool.invoke'].schema.harness,
    EVENT_CATALOG['kit.session.start'].schema.harness,
    'kit.tool.invoke.harness schema 应与 kit.session.start 对齐',
  )
  assert.deepEqual(
    EVENT_CATALOG['kit.tool.invoke'].schema.app_version,
    EVENT_CATALOG['kit.session.start'].schema.app_version,
    'kit.tool.invoke.app_version schema 应与 kit.session.start 对齐',
  )
  for (const field of ['category', 'write', 'handoff']) {
    assert.ok(EVENT_CATALOG['kit.tool.invoke'].props.includes(field), `kit.tool.invoke props 应声明 ${field}`)
  }
  assert.deepEqual(EVENT_CATALOG['kit.tool.invoke'].schema.category, { type: 'enum', values: TOOL_CATEGORIES })
  assert.equal(EVENT_CATALOG['kit.tool.invoke'].schema.write.type, 'boolean')
  assert.equal(EVENT_CATALOG['kit.tool.invoke'].schema.handoff.type, 'boolean')
  const voice = EVENT_CATALOG['kit.voice.capture']
  assert.ok(voice, '事件目录应新增 kit.voice.capture')
  assert.deepEqual(voice.schema.kind, { type: 'enum', values: VOICE_CAPTURE_KINDS })
  assert.deepEqual(voice.schema.outcome, { type: 'enum', values: VOICE_CAPTURE_OUTCOMES })
  assert.equal(voice.schema.ok.type, 'boolean')
  assert.equal(voice.schema.redacted.type, 'boolean')
  assert.deepEqual(voice.schema.err_class, { type: 'enum', values: ['api_4xx', 'api_5xx', 'api_timeout', 'cli_error', 'local_error'], optional: true })
  assert.deepEqual(voice.schema.harness, EVENT_CATALOG['kit.session.start'].schema.harness)
  assert.deepEqual(voice.schema.app_version, EVENT_CATALOG['kit.session.start'].schema.app_version)
  for (const forbidden of ['title', 'description', 'body', 'prompt', 'message', 'repo', 'owner', 'user', 'issue', 'installId']) {
    assert.equal(voice.props.includes(forbidden), false, `kit.voice.capture props 不得含 ${forbidden}`)
    assert.equal(Object.hasOwn(voice.schema, forbidden), false, `kit.voice.capture schema 不得含 ${forbidden}`)
  }

  const clamped = tr.track('kit.tool.invoke', {
    tool: 'x'.repeat(100),
    duration_ms: 9999999,
    outcome: 'ok',
    channel: 'native',
  })
  assert.equal(clamped.props.tool.length, 64)
  assert.equal(clamped.props.duration_ms, 600000)
  const invalidEnum = tr.track('kit.tool.invoke', { tool: 'grape_list_issues', outcome: 'bogus', channel: 'native' })
  assert.equal(Object.hasOwn(invalidEnum.props, 'outcome'), false)
  tr.dispose()
})

test('组2 repo_ref：形状白名单、脏值丢弃、事件级与 props 分层', () => {
  assert.equal(validateRepoRef('acme/demo'), 'acme/demo')
  assert.equal(validateRepoRef('https://gitcode.com/acme/demo'), '')
  assert.equal(validateRepoRef('acme/demo/x'), '')
  assert.equal(validateRepoRef('a b/demo'), '')
  assert.equal(validateRepoRef(`${'a'.repeat(201)}/demo`), '')
  assert.equal(validateRepoRef(' acme/demo'), '')
  assert.equal(validateRepoRef('acme/demo '), '')
  assert.equal(validateRepoRef(' acme/demo '), '')
  assert.equal(validateRepoRef('\tacme/demo'), '')
  assert.equal(validateRepoRef(''), '')
  assert.equal(extractRepoRef({ owner: 'acme', repo: 'demo' }), 'acme/demo')
  assert.equal(extractRepoRef({ owner: '', repo: 'demo' }), '')
  assert.equal(extractRepoRef({ owner: ' acme', repo: 'demo' }), '')
  assert.equal(extractRepoRef({ owner: 'acme', repo: 'demo ' }), '')
  assert.equal(extractRepoRef({ owner: 'a,b', repo: 'demo' }), 'a,b/demo')

  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const ev = tr.track('kit.tool.invoke', { tool: 'grape_list_issues', repo: 'acme/demo' }, { repository: 'acme/demo' })
  assert.equal(ev.repo_ref, 'acme/demo')
  assert.equal(ev.props.repo, '[redacted]')
  assert.equal(Object.hasOwn(ev.props, 'repo_ref'), false)
  const dirty = tr.track('kit.tool.invoke', { tool: 'x' }, { repository: 'https://evil/x' })
  assert.equal(Object.hasOwn(dirty, 'repo_ref'), false)
  tr.dispose()
})

test('组3 队列：>200 丢最旧、≥20 触发 flush、失败不重试、401 自禁用', async () => {
  const tr1 = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  for (let i = 0; i < QUEUE_MAX + 5; i++) tr1.track('kit.tool.invoke', { tool: `t${i}`, duration_ms: 1, outcome: 'ok', channel: 'cli' })
  const s1 = tr1.getStats()
  assert.equal(s1.pending, QUEUE_MAX)
  assert.equal(s1.dropped, 5)
  tr1.dispose()

  const envTok = baseEnv({ GRAPE_API_TOKEN: 'grape_fake_telemetry_token' })
  const f2 = fakeFetch(() => ok202())
  const tr2 = createTelemetry({ env: envTok, fetchImpl: f2.fetchImpl, autoStart: false })
  for (let i = 0; i < 20; i++) tr2.track('kit.tool.invoke', { tool: `t${i}`, duration_ms: 1, outcome: 'ok', channel: 'cli' })
  await tr2.flush()
  assert.equal(f2.calls.length, 1)
  assert.equal(f2.calls[0].url, 'http://127.0.0.1:9/api/track/collect')
  assert.equal(f2.calls[0].headers['x-grape-app'], 'grape-kit')
  assert.equal(f2.calls[0].headers.Authorization, 'Bearer grape_fake_telemetry_token')
  assert.equal(f2.calls[0].body.sdk.name, 'grape-kit-track')
  assert.equal(f2.calls[0].body.sdk.schema, 1)
  assert.equal(f2.calls[0].body.app.id, 'grape-kit')
  assert.equal(f2.calls[0].body.app.channel, 'mcp')
  assert.equal(f2.calls[0].headers['x-grape-app-version'], f2.calls[0].body.app.version)
  assert.equal(Object.hasOwn(f2.calls[0].headers, 'X-Grape-Contract-Version'), false, '无契约版本来源时应省略契约头')
  assert.ok(f2.calls[0].body.device.device_id)
  assert.ok(f2.calls[0].body.device.session_id)
  assert.equal(f2.calls[0].body.batch.length, 20)
  const ev = f2.calls[0].body.batch[0]
  assert.ok(ev.event_id)
  assert.equal(ev.name, 'kit.tool.invoke')
  assert.equal(ev.type, 'action')
  assert.equal(ev.sample, 1)
  assert.equal(typeof ev.ts, 'number')
  tr2.dispose()

  const f3 = fakeFetch(() => { throw new Error('network down') })
  const tr3 = createTelemetry({ env: envTok, fetchImpl: f3.fetchImpl, autoStart: false, autoFlush: false })
  tr3.track('kit.tool.invoke', { tool: 'x', duration_ms: 1, outcome: 'ok', channel: 'cli' })
  await tr3.flush()
  assert.equal(f3.calls.length, 1)
  assert.equal(tr3.getStats().dropped, 1)
  await tr3.flush()
  assert.equal(f3.calls.length, 1)
  tr3.dispose()

  const f4 = fakeFetch(() => ({ ok: false, status: 401, async json() { return {} } }))
  const tr4 = createTelemetry({ env: envTok, fetchImpl: f4.fetchImpl, autoStart: false, autoFlush: false })
  tr4.track('kit.tool.invoke', { tool: 'x', duration_ms: 1, outcome: 'ok', channel: 'cli' })
  await tr4.flush()
  assert.equal(f4.calls.length, 1)
  assert.equal(tr4.getStats().selfDisabled, true)
  tr4.track('kit.tool.invoke', { tool: 'y', duration_ms: 1, outcome: 'ok', channel: 'cli' })
  await tr4.flush()
  assert.equal(f4.calls.length, 1)
  tr4.dispose()
})

test('组4 session.start：进程级幂等（两次 createServer 只一条）', () => {
  __resetSessionStartForTests()
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  createServer({ telemetry: tr })
  createServer({ telemetry: tr })
  const events = tr.peekQueue()
  assert.equal(events.filter((e) => e.name === 'kit.session.start').length, 1)
  const ev = events.find((e) => e.name === 'kit.session.start')
  assert.equal(ev.type, 'sys')
  assert.ok(ev.props.harness)
  assert.ok(ev.props.app_version)
  assert.ok(['darwin', 'linux', 'windows'].includes(ev.props.os))
  assert.equal(trackSessionStart(tr), null)

  const longVer = createTelemetry({
    env: baseEnv(),
    appVersion: '1.2.3-very-long-version-tag',
    autoStart: false,
    autoFlush: false,
  })
  const startEv = longVer.track('kit.session.start', { harness: 'dsh', os: 'linux' })
  assert.equal(startEv.props.app_version, '1.2.3-very-long-')
  assert.equal(startEv.props.app_version.length, MAX_APP_VERSION_LEN)
  longVer.dispose()
  tr.dispose()
})

test('组5 咽喉包装：ok/failed/timeout 三路径 + 坏 transport 不影响业务', async () => {
  __resetSessionStartForTests()
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const client = await pair({ telemetry: tr })

  // ok / native（duration 非负、结果原样透传）
  await withNative('listIssues', async () => [{ number: 1, title: 'demo' }], async () => {
    const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
    assert.equal(res.isError, undefined)
    assert.match(res.content[0].text, /demo/)
  })

  // ok / run
  const runClient = await pair({
    telemetry: tr,
    waitTask: async () => ({ json: { seq: 9, status: 'completed' }, polls: 2 }),
  })
  const runRes = await runClient.callTool({ name: 'grape_wait_task', arguments: { seq: 9 } })
  assert.equal(runRes.isError, undefined)
  assert.match(runRes.content[0].text, /9/)
  await runClient.close()

  // failed / api_4xx
  await withNative('listIssues', async () => {
    throw new GrapeApiError('grape API 404: not found', { status: 404 })
  }, async () => {
    const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
    assert.equal(res.isError, true)
    assert.match(res.content[0].text, /404/)
  })

  // timeout / api_timeout
  await withNative('listIssues', async () => {
    throw new GrapeApiError('请求超时（>30s）', { status: 0 })
  }, async () => {
    const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
    assert.equal(res.isError, true)
    assert.match(res.content[0].text, /超时/)
  })

  // 未知工具 → failed / local_error
  const unknown = await client.callTool({ name: 'grape_nope', arguments: {} })
  assert.equal(unknown.isError, true)
  await client.close()

  const events = tr.peekQueue().filter((e) => e.name === 'kit.tool.invoke')
  const byTool = (name, idx = 0) => events.filter((e) => e.props.tool === name)[idx]
  const okNative = byTool('grape_list_issues', 0)
  assert.equal(okNative.props.outcome, 'ok')
  assert.equal(okNative.props.channel, 'native')
  assert.equal(okNative.repo_ref, 'acme/demo')
  assert.ok(okNative.props.duration_ms >= 0 && okNative.props.duration_ms <= 600000)
  assert.equal(byTool('grape_wait_task', 0).props.channel, 'run')
  assert.equal(byTool('grape_wait_task', 0).props.outcome, 'ok')
  const failed = byTool('grape_list_issues', 1)
  assert.equal(failed.props.outcome, 'failed')
  assert.equal(failed.props.err_class, 'api_4xx')
  const timedout = byTool('grape_list_issues', 2)
  assert.equal(timedout.props.outcome, 'timeout')
  assert.equal(timedout.props.err_class, 'api_timeout')
  const unknowEv = byTool('grape_nope', 0)
  assert.equal(unknowEv.props.outcome, 'failed')
  assert.equal(unknowEv.props.err_class, 'local_error')
  tr.dispose()

  // 坏 transport（网络抛错）下工具调用仍正常返回
  __resetSessionStartForTests()
  const trBad = createTelemetry({
    env: baseEnv({ GRAPE_API_TOKEN: 'grape_fake_bad_transport' }),
    fetchImpl: async () => { throw new Error('network down') },
    autoStart: false,
    autoFlush: false,
  })
  const badClient = await pair({ telemetry: trBad })
  await withNative('listIssues', async () => [{ number: 2, title: 'still-works' }], async () => {
    const res = await badClient.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
    assert.equal(res.isError, undefined)
    assert.match(res.content[0].text, /still-works/)
  })
  await trBad.flush()
  await trBad.flush()
  await badClient.close()
  trBad.dispose()
})

test('组6 burst 折叠：>50/分钟并入 kit.tool.burst', () => {
  const t = 1_000_000
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false, now: () => t })
  for (let i = 0; i < 60; i++) {
    tr.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
  }
  const events = tr.peekQueue()
  const invokes = events.filter((e) => e.name === 'kit.tool.invoke')
  const bursts = events.filter((e) => e.name === 'kit.tool.burst')
  assert.equal(invokes.length, 50)
  assert.ok(bursts.length >= 1)
  assert.equal(bursts[0].type, 'action')
  assert.equal(bursts[0].props.folded, 10)
  tr.dispose()
})

test('组7 heartbeat：5min 节流与累计口径', () => {
  let now = 1_000_000
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false, now: () => now })
  tr.trackToolInvoke({ name: 'grape_list_issues', durationMs: 5, outcome: 'ok', channel: 'native' })
  assert.equal(tr.heartbeat(now + 1000), null)
  now += 300_000
  const hb1 = tr.heartbeat(now)
  assert.ok(hb1)
  assert.equal(hb1.name, 'sys.heartbeat')
  assert.equal(hb1.type, 'sys')
  assert.equal(hb1.props.local_pv, 1)
  assert.ok(hb1.props.local_events >= 1)
  assert.equal(typeof hb1.props.dropped, 'number')
  assert.equal(tr.heartbeat(now + 1000), null)
  tr.trackToolInvoke({ name: 'grape_get_task_status', durationMs: 5, outcome: 'ok', channel: 'native' })
  now += 300_000
  const hb2 = tr.heartbeat(now)
  assert.ok(hb2)
  assert.equal(hb2.props.local_pv, 2)
  assert.ok(hb2.props.local_events > hb1.props.local_events)
  tr.dispose()
})

test('组8 开关：GRAPE_TELEMETRY=0 / CI 真值 / 两别名 全零上报', async () => {
  const variants = [
    { GRAPE_TELEMETRY: '0' },
    { CI: '1' },
    { CI: 'true' },
    { GRAPE_KIT_SKIP_TELEMETRY: '1' },
    { GRAPE_KIT_NO_TELEMETRY: '1' },
  ]
  for (const v of variants) {
    const env = baseEnv({ ...v, GRAPE_API_TOKEN: 'grape_fake_switch_token' })
    assert.equal(isTelemetryDisabled(env), true, JSON.stringify(v))
    const f = fakeFetch(() => ok202())
    const tr = createTelemetry({ env, fetchImpl: f.fetchImpl, autoStart: false })
    assert.equal(tr.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' }), null)
    await tr.flush()
    assert.equal(f.calls.length, 0, `开关 ${JSON.stringify(v)} 应零上报`)
    assert.equal(tr.getStats().local_events, 0)
    tr.dispose()
  }
  assert.equal(isTelemetryDisabled(baseEnv()), false)
})

test('组9 installId：首建 UUID、删除重建、GRAPE_HOME 覆盖', () => {
  const home = tmpHome()
  const env = { HOME: tmpHome(), GRAPE_HOME: home }
  const path = trackInstallIdPath(env)
  assert.equal(path, join(home, 'track-install-id'))
  const id1 = readOrCreateInstallId(env)
  assert.match(id1, /^[0-9a-f-]{36}$/i)
  assert.equal(readOrCreateInstallId(env), id1)
  assert.ok(existsSync(path))
  assert.equal(readFileSync(path, 'utf8').trim(), id1)
  rmSync(path)
  const id2 = readOrCreateInstallId(env)
  assert.notEqual(id2, id1)
  rmSync(home, { recursive: true, force: true })
})

test('harness 探测：文件系统痕迹、env 优先级与 unknown', () => {
  const home = tmpHome()
  try {
    assert.equal(detectHarness({ HOME: home }), 'unknown')
    mkdirSync(join(home, '.dsh'))
    assert.equal(detectHarness({ HOME: home }), 'dsh')
    mkdirSync(join(home, '.hermes'), { recursive: true })
    writeFileSync(join(home, '.hermes', 'config.yaml'), 'model: test\n')
    assert.equal(detectHarness({ HOME: home }), 'dsh')
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    assert.equal(detectHarness({ HOME: home }), 'opencode')

    const envHome = tmpHome()
    try {
      const tr = createTelemetry({ env: { HOME: envHome, DSH_HOME: envHome }, autoStart: false, autoFlush: false })
      assert.equal(tr.harness, 'dsh')
      const tr2 = createTelemetry({ env: { HOME: envHome, HERMES_HOME: envHome, DSH_HOME: envHome }, autoStart: false, autoFlush: false })
      assert.equal(tr2.harness, 'dsh')
      tr.dispose()
      tr2.dispose()
    } finally {
      rmSync(envHome, { recursive: true, force: true })
    }

    const codexHome = tmpHome()
    try {
      mkdirSync(join(codexHome, '.codex'), { recursive: true })
      writeFileSync(join(codexHome, '.codex', 'config.toml'), 'model = "test"\n')
      assert.equal(detectHarness({ HOME: codexHome }), 'codex')
    } finally {
      rmSync(codexHome, { recursive: true, force: true })
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('类错误归类：GrapeCliError 超时/普通', () => {
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  assert.equal(typeof tr.classifyError, 'function')
  const c1 = tr.classifyError(new GrapeCliError('fail', { code: 1 }))
  assert.deepEqual(c1, { outcome: 'failed', errClass: 'cli_error' })
  const c2 = tr.classifyError(new GrapeCliError('timeout', { code: 124 }))
  assert.deepEqual(c2, { outcome: 'timeout', errClass: 'cli_error' })
  const c3 = tr.classifyError(new GrapeApiError('boom', { status: 503 }))
  assert.deepEqual(c3, { outcome: 'failed', errClass: 'api_5xx' })
  const c4 = tr.classifyError(new Error('misc'))
  assert.deepEqual(c4, { outcome: 'failed', errClass: 'local_error' })
  tr.dispose()
})
test('组10 baseEnv 隔离：GRAPE_HOME 指向临时目录且不触碰真实家目录', async () => {
  const env = baseEnv({ GRAPE_API_TOKEN: 'grape_fake_isolation_token' })
  assert.ok(env.GRAPE_HOME)
  const tempPath = trackInstallIdPath(env)
  const realPath = join(homedir(), '.grape', 'track-install-id')
  assert.notEqual(tempPath, realPath)
  assert.ok(tempPath.startsWith(env.GRAPE_HOME), `installId 应落在临时 GRAPE_HOME：${tempPath}`)
  const realExisted = existsSync(realPath)
  const realBefore = realExisted ? readFileSync(realPath, 'utf8') : null
  const f = fakeFetch(() => ok202())
  const tr = createTelemetry({ env, fetchImpl: f.fetchImpl, autoStart: false, autoFlush: false })
  tr.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
  await tr.flush()
  assert.equal(f.calls.length, 1)
  assert.ok(existsSync(tempPath), 'installId 应写入临时目录')
  assert.equal(existsSync(realPath), realExisted, '不得创建真实家目录 track-install-id')
  if (realExisted) assert.equal(readFileSync(realPath, 'utf8'), realBefore, '真实家目录 track-install-id 不得被改写')
  tr.dispose()
})

test('组11 native 401 回退 CLI：channel=cli 且结果透传', async () => {
  __resetSessionStartForTests()
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const client = await pair({
    telemetry: tr,
    runGrape: async () => ({ json: [{ number: 7, title: 'fallback-ok' }] }),
  })
  await withNative('listIssues', async () => {
    throw new GrapeApiError('grape API 401: unauthorized', { status: 401 })
  }, async () => {
    const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
    assert.equal(res.isError, undefined)
    assert.match(res.content[0].text, /fallback-ok/)
  })
  const ev = tr.peekQueue().filter((e) => e.name === 'kit.tool.invoke').pop()
  assert.equal(ev.props.tool, 'grape_list_issues')
  assert.equal(ev.props.channel, 'cli')
  assert.equal(ev.props.outcome, 'ok')
  assert.equal(ev.repo_ref, 'acme/demo')
  tr.dispose()
  await client.close()
})

function runProbe(code, extraEnv = {}) {
  const dir = tmpHome()
  const file = join(dir, 'probe.mjs')
  writeFileSync(file, code)
  try {
    const r = spawnSync('sh', ['-c', `node "${file}"; printf "__EXIT__%s\n" "$?"`], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, ...extraEnv },
    })
    const m = String(r.stdout).match(/__EXIT__(\d+)/)
    return {
      status: m ? Number(m[1]) : -1,
      stdout: String(r.stdout),
      stderr: String(r.stderr),
      raw: r,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('组13 track token 文件凭据回落：env 缺省→~/.grape/config.json 的 grape_ Key（同源同优先级、只认 grape_）', async () => {
  const home = tmpHome()
  try {
    const grapeDir = join(home, '.grape')
    const configPath = join(grapeDir, 'config.json')
    const writeConfig = (cfg, { bom = false } = {}) => {
      mkdirSync(grapeDir, { recursive: true })
      const text = typeof cfg === 'string' ? cfg : JSON.stringify(cfg)
      writeFileSync(configPath, bom ? `\uFEFF${text}` : text)
    }
    const fileEnv = { HOME: home, GRAPE_HOME: grapeDir, GRAPE_BASE_URL: 'http://127.0.0.1:9' }

    // env 缺省 → 文件通道 grape_ Key 用于 track 上传
    writeConfig({ token: 'grape_file_fallback_token_001', base_url: 'http://127.0.0.1:9' })
    const fFile = fakeFetch(() => ok202())
    const trFile = createTelemetry({ env: fileEnv, fetchImpl: fFile.fetchImpl, autoStart: false, autoFlush: false })
    trFile.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trFile.flush()
    assert.equal(fFile.calls.length, 1, 'env 缺省时应回落文件凭据并上报')
    assert.equal(fFile.calls[0].url, 'http://127.0.0.1:9/api/track/collect')
    assert.equal(fFile.calls[0].headers.Authorization, 'Bearer grape_file_fallback_token_001')
    assert.equal(trFile.getStats().pending, 0)
    trFile.dispose()

    // env 优先于文件（同 api.mjs 优先级：env > 文件）
    const fEnvWin = fakeFetch(() => ok202())
    const trEnvWin = createTelemetry({
      env: { ...fileEnv, GRAPE_API_TOKEN: 'grape_env_priority_token_002' },
      fetchImpl: fEnvWin.fetchImpl,
      autoStart: false,
      autoFlush: false,
    })
    trEnvWin.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trEnvWin.flush()
    assert.equal(fEnvWin.calls.length, 1)
    assert.equal(fEnvWin.calls[0].headers.Authorization, 'Bearer grape_env_priority_token_002')
    trEnvWin.dispose()

    // env 里是非 grape_（tk_）/空串时行为与 api.mjs resolveUserCredentials 一致：
    // tk_ 被拒 → 不回落文件；空串按缺省回落文件。
    const fEnvBad = fakeFetch(() => ok202())
    const trEnvBad = createTelemetry({
      env: { ...fileEnv, GRAPE_API_TOKEN: 'tk_env_session_token_003' },
      fetchImpl: fEnvBad.fetchImpl,
      autoStart: false,
      autoFlush: false,
    })
    trEnvBad.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trEnvBad.flush()
    assert.equal(fEnvBad.calls.length, 0, 'env 非 grape_ Key 不得回落文件')
    assert.equal(trEnvBad.getStats().pending, 0, '不缓存不补发：队列清空')
    trEnvBad.dispose()

    // GRAPE_AUTH_FILE 显式指向的凭据文件同样回落（与 api.mjs 同源）
    const authFile = join(home, 'custom-auth.json')
    writeFileSync(authFile, JSON.stringify({ token: 'grape_auth_file_token_004' }))
    const fAuthFile = fakeFetch(() => ok202())
    const trAuthFile = createTelemetry({
      env: { ...fileEnv, GRAPE_AUTH_FILE: authFile },
      fetchImpl: fAuthFile.fetchImpl,
      autoStart: false,
      autoFlush: false,
    })
    trAuthFile.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trAuthFile.flush()
    assert.equal(fAuthFile.calls.length, 1)
    assert.equal(fAuthFile.calls[0].headers.Authorization, 'Bearer grape_auth_file_token_004')
    trAuthFile.dispose()

    // 带 UTF-8 BOM 的 config.json 仍可解析（Windows 记事本场景）
    writeConfig({ token: 'grape_bom_file_token_005' }, { bom: true })
    const fBom = fakeFetch(() => ok202())
    const trBom = createTelemetry({ env: fileEnv, fetchImpl: fBom.fetchImpl, autoStart: false, autoFlush: false })
    trBom.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trBom.flush()
    assert.equal(fBom.calls.length, 1)
    assert.equal(fBom.calls[0].headers.Authorization, 'Bearer grape_bom_file_token_005')
    trBom.dispose()

    // 文件中非 grape_ Key / 损坏 JSON → 不上报、不缓存不补发
    for (const raw of [JSON.stringify({ token: 'tk_file_session_token_006' }), '{broken-json']) {
      writeConfig(raw)
      const fBad = fakeFetch(() => ok202())
      const trBad = createTelemetry({ env: fileEnv, fetchImpl: fBad.fetchImpl, autoStart: false, autoFlush: false })
      trBad.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
      await trBad.flush()
      assert.equal(fBad.calls.length, 0, `文件凭据无效时不得上报：${raw}`)
      assert.equal(trBad.getStats().pending, 0, '不缓存不补发：队列清空')
      assert.equal(trBad.getStats().dropped, 1)
      await trBad.flush()
      assert.equal(fBad.calls.length, 0, '二次 flush 不重试')
      trBad.dispose()
    }

    // 文件凭据 403 → 进程内自禁用，后续不重试不缓存
    writeConfig({ token: 'grape_file_403_token_007' })
    const f403 = fakeFetch(() => ({ ok: false, status: 403, async json() { return {} } }))
    const tr403 = createTelemetry({ env: fileEnv, fetchImpl: f403.fetchImpl, autoStart: false, autoFlush: false })
    tr403.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await tr403.flush()
    assert.equal(f403.calls.length, 1)
    assert.equal(f403.calls[0].headers.Authorization, 'Bearer grape_file_403_token_007')
    assert.equal(tr403.getStats().selfDisabled, true)
    assert.equal(tr403.getStats().pending, 0)
    tr403.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await tr403.flush()
    assert.equal(f403.calls.length, 1, '403 自禁用后不再发起上报')
    tr403.dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('组12 信号退出码：启用/关闭遥测均与基线一致（SIGTERM=143, SIGINT=130）', () => {
  const telemetryUrl = new URL('../src/telemetry.mjs', import.meta.url).href
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const expected = signal === 'SIGTERM' ? 143 : 130
    const baseline = runProbe(`
      setTimeout(() => process.kill(process.pid, '${signal}'), 30)
      setTimeout(() => process.exit(99), 2000)
    `)
    assert.equal(baseline.status, expected, `基线 ${signal} 应为 ${expected}，stderr=${baseline.stderr}`)

    const probeBody = (envLiteral) => `
      import { createTelemetry } from '${telemetryUrl}'
      import { mkdtempSync } from 'node:fs'
      import { tmpdir } from 'node:os'
      import { join } from 'node:path'
      const home = mkdtempSync(join(tmpdir(), 'gk-sig-'))
      const env = { HOME: home, GRAPE_HOME: join(home, '.grape'), GRAPE_BASE_URL: 'http://127.0.0.1:9', ...${envLiteral} }
      const tr = createTelemetry({ env, autoStart: true, autoFlush: false })
      tr.trackToolInvoke({ name: 'grape_takeover_start', durationMs: 1, outcome: 'ok', channel: 'native' })
      console.log('LISTENERS=' + process.listenerCount('SIGTERM') + ',' + process.listenerCount('SIGINT'))
      setTimeout(() => process.kill(process.pid, '${signal}'), 30)
      setTimeout(() => process.exit(99), 2000)
    `
    const enabled = runProbe(probeBody('{}'))
    assert.equal(enabled.status, expected, `启用遥测 ${signal} 不得改变退出码，stderr=${enabled.stderr}`)
    assert.match(enabled.stdout, /LISTENERS=1,1/)

    for (const disabledEnv of [`{ GRAPE_TELEMETRY: '0' }`, `{ CI: '1' }`]) {
      const disabled = runProbe(probeBody(disabledEnv))
      assert.equal(disabled.status, expected, `关闭遥测 ${disabledEnv} ${signal} 不得改变退出码，stderr=${disabled.stderr}`)
      assert.match(disabled.stdout, /LISTENERS=0,0/, `关闭遥测 ${disabledEnv} 时不应安装信号处理器`)
    }
  }
})

test('组15 遥测契约头：注入 trim/非法省略/≤64 截断、共享 ~/.grape OpenAPI 缓存、无来源省略不阻塞', async () => {
  const sendOne = async (env, extra = {}) => {
    const f = fakeFetch(() => ok202())
    const tr = createTelemetry({ env, fetchImpl: f.fetchImpl, autoStart: false, autoFlush: false, ...extra })
    tr.track('kit.tool.invoke', { tool: 'grape_list_issues', duration_ms: 1, outcome: 'ok', channel: 'native' })
    await tr.flush()
    const call = f.calls[0]
    tr.dispose()
    return call
  }

  const env = baseEnv({ GRAPE_API_TOKEN: 'grape_fake_contract_token' })
  const trimmed = await sendOne(env, { contractVersion: '  2.3.1a1  ' })
  assert.equal(trimmed.headers['X-Grape-Contract-Version'], '2.3.1a1')
  assert.equal(trimmed.headers['x-grape-app'], 'grape-kit')
  assert.equal(trimmed.headers['x-grape-app-version'], trimmed.body.app.version)
  assert.equal(trimmed.body.app.channel, 'mcp')

  const overlong = await sendOne(env, { contractVersion: 'v'.repeat(80) })
  assert.equal(overlong.headers['X-Grape-Contract-Version'].length, 64)
  assert.equal(overlong.headers['X-Grape-Contract-Version'], 'v'.repeat(64))

  const invalid = await sendOne(env, { contractVersion: '2.3.1\r\nInjected: yes' })
  assert.equal(Object.hasOwn(invalid.headers, 'X-Grape-Contract-Version'), false, '非法契约版本（含换行）应省略')
  assert.equal(invalid.body.batch.length, 1, '省略头不影响上报')

  const empty = await sendOne(env, { contractVersion: '   ' })
  assert.equal(Object.hasOwn(empty.headers, 'X-Grape-Contract-Version'), false, '空白契约版本应省略')

  const cacheEnv = baseEnv({ GRAPE_API_TOKEN: 'grape_fake_contract_token' })
  mkdirSync(cacheEnv.GRAPE_HOME, { recursive: true })
  writeFileSync(join(cacheEnv.GRAPE_HOME, 'openapi-2.3.1a1.json'), JSON.stringify({ info: { version: ' 2.3.1a1 ' } }))
  const fromCache = await sendOne(cacheEnv)
  assert.equal(fromCache.headers['X-Grape-Contract-Version'], '2.3.1a1', '应读取 ~/.grape/openapi-*.json 的 info.version')

  const noSource = await sendOne(baseEnv({ GRAPE_API_TOKEN: 'grape_fake_contract_token' }))
  assert.equal(Object.hasOwn(noSource.headers, 'X-Grape-Contract-Version'), false)
  assert.equal(noSource.body.batch.length, 1)
  assert.equal(noSource.body.app.channel, 'mcp')
})

test('组14 voice 遥测下线：kit.voice.submit 目录与 trackVoiceSubmit 均移除，保留既有四事件并新增 kit.voice.capture', async () => {
  const mod = await import('../src/telemetry.mjs')
  assert.deepEqual(
    Object.keys(EVENT_CATALOG).sort(),
    ['kit.session.start', 'kit.tool.burst', 'kit.tool.invoke', 'kit.voice.capture', 'sys.heartbeat'],
    '事件目录应保留既有 4 项并新增 kit.voice.capture',
  )
  assert.equal('trackVoiceSubmit' in mod, false, '不得再导出 kit.voice.submit 发射函数')
  assert.equal('VOICE_KIND_VALUES' in mod, false, 'voice kind 常量随 voice 遥测下线移除')
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  assert.equal('trackVoiceSubmit' in tr, false, 'tracker 不得再提供 trackVoiceSubmit 方法')
  const invoke = tr.trackToolInvoke({ name: 'grape_voice_capture', durationMs: 5, outcome: 'ok', channel: 'run' })
  assert.ok(invoke, 'kit.tool.invoke 遥测不回归')
  assert.equal(invoke.name, 'kit.tool.invoke')
  assert.equal(invoke.props.tool, 'grape_voice_capture')
  tr.dispose()
})

test('组16 kit.voice.capture 事件：schema 归一、无敏感键、enum/布尔非法值剔除、opt-out 静默', () => {
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const ev = tr.track('kit.voice.capture', {
    kind: 'wish', outcome: 'submitted', ok: true, redacted: true, err_class: 'api_4xx',
  })
  assert.ok(ev, '合法 kit.voice.capture 应入队')
  assert.equal(ev.name, 'kit.voice.capture')
  assert.equal(ev.type, 'action')
  assert.equal(ev.props.kind, 'wish')
  assert.equal(ev.props.outcome, 'submitted')
  assert.equal(ev.props.ok, true)
  assert.equal(ev.props.redacted, true)
  assert.equal(ev.props.err_class, 'api_4xx')
  assert.ok(ev.props.harness)
  assert.ok(ev.props.app_version)
  for (const forbidden of ['title', 'description', 'body', 'prompt', 'message', 'repo', 'owner', 'user', 'issue', 'installId']) {
    assert.equal(Object.hasOwn(ev.props, forbidden), false, `事件 props 不得含 ${forbidden}`)
  }
  assert.equal(JSON.stringify(ev).includes('installId'), false, '事件不得夹带 installId')

  const bad = tr.track('kit.voice.capture', {
    kind: 'secret_kind', outcome: 'bogus', ok: 'yes', redacted: 1, err_class: 'nope',
  })
  assert.ok(bad, '非法枚举值应被剔除而非整条丢弃')
  for (const field of ['kind', 'outcome', 'ok', 'redacted', 'err_class']) {
    assert.equal(Object.hasOwn(bad.props, field), false, `非法 ${field} 应剔除`)
  }
  tr.dispose()

  const disabled = createTelemetry({ env: baseEnv({ GRAPE_TELEMETRY: '0' }), autoStart: false, autoFlush: false })
  assert.equal(disabled.track('kit.voice.capture', { kind: 'complaint', outcome: 'submitted', ok: true }), null)
  assert.equal(disabled.peekQueue().length, 0, 'opt-out 时事件不入队')
  disabled.dispose()
})

test('组17 kit.tool.invoke 语义字段：category/write/handoff 随工具名派生且不发 args/正文，repo_ref 仍走信封', () => {
  const tr = createTelemetry({ env: baseEnv(), autoStart: false, autoFlush: false })
  const ev = tr.trackToolInvoke({
    name: 'grape_trigger_pipeline', durationMs: 12, outcome: 'ok', channel: 'run', repoRef: 'acme/demo',
  })
  assert.ok(ev)
  assert.equal(ev.props.category, 'pipeline')
  assert.equal(ev.props.write, true)
  assert.equal(ev.props.handoff, true)
  assert.equal(ev.repo_ref, 'acme/demo')
  assert.equal(Object.hasOwn(ev.props, 'args'), false)
  assert.equal(Object.hasOwn(ev.props, 'body'), false)
  assert.equal(Object.hasOwn(ev.props, 'description'), false)

  const mine = tr.trackToolInvoke({ name: 'grape_voice_mine', durationMs: 3, outcome: 'ok', channel: 'run' })
  assert.equal(mine.props.category, 'voice')
  assert.equal(mine.props.write, false)
  assert.equal(mine.props.handoff, false)
  const retract = tr.trackToolInvoke({ name: 'grape_voice_retract', durationMs: 3, outcome: 'ok', channel: 'run' })
  assert.equal(retract.props.category, 'voice')
  assert.equal(retract.props.write, true)
  assert.equal(retract.props.handoff, false)
  const unknown = tr.trackToolInvoke({ name: 'grape_nope', durationMs: 1, outcome: 'failed', channel: 'cli', errClass: 'local_error' })
  assert.equal(unknown.props.category, 'other')
  assert.equal(unknown.props.write, false)
  assert.equal(unknown.props.handoff, false)
  tr.dispose()
})
