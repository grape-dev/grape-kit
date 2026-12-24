/**
 * Issue #85/#94 遥测本地冒烟六步（零真实外网）：本地 http 模拟 /api/track/collect。
 * 运行：node scripts/smoke-telemetry.mjs
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createTelemetry,
  __resetSessionStartForTests,
  sanitizeProps,
  MAX_VALUE_LEN,
} from '../src/telemetry.mjs'
import { createServer } from '../src/server.mjs'

const step = (n, title) => console.log(`\n== Step ${n}: ${title}`)
const ok = (msg) => console.log(`[PASS] ${msg}`)

async function main() {
  const home = mkdtempSync(join(tmpdir(), 'grape-kit-smoke-telemetry-'))
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* ignore */ }
      received.push({ method: req.method, url: req.url, headers: req.headers, body })
      res.writeHead(202, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, accepted: body?.batch?.length ?? 0 }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  const env = {
    HOME: home,
    GRAPE_HOME: join(home, '.grape'),
    GRAPE_BASE_URL: base,
    GRAPE_API_TOKEN: 'grape_smoke_fake_token_000',
  }

  try {
    // Step 1: 触发（createServer 产生 session.start + 直接 trackToolInvoke）
    step(1, '触发 fake CallTool / session.start')
    __resetSessionStartForTests()
    const tr = createTelemetry({ env, autoStart: false, autoFlush: false })
    createServer({ telemetry: tr })
    tr.trackToolInvoke({ name: 'grape_list_issues', durationMs: 12, outcome: 'ok', channel: 'native', repoRef: 'acme/demo' })
    const events = tr.peekQueue()
    assert.ok(events.some((e) => e.name === 'kit.session.start'))
    assert.ok(events.some((e) => e.name === 'kit.tool.invoke'))
    ok(`触发事件数=${events.length}（session.start + tool.invoke）`)

    // Step 2: 事件形状/字段完整
    step(2, '构造事件形状校验')
    for (const ev of events) {
      assert.match(ev.event_id, /^[0-9a-f-]{36}$/i)
      assert.match(ev.name, /^[a-z][a-z0-9_.]{2,63}$/)
      assert.ok(['sys', 'action'].includes(ev.type))
      assert.equal(typeof ev.ts, 'number')
      assert.equal(ev.sample, 1)
      assert.equal(typeof ev.props, 'object')
      assert.ok(ev.props.harness)
      assert.ok(ev.props.app_version)
    }
    const invoke = events.find((e) => e.name === 'kit.tool.invoke')
    assert.equal(invoke.type, 'action')
    assert.equal(invoke.props.tool, 'grape_list_issues')
    assert.equal(invoke.props.duration_ms, 12)
    assert.equal(invoke.props.outcome, 'ok')
    assert.equal(invoke.props.channel, 'native')
    assert.equal(invoke.repo_ref, 'acme/demo')
    assert.equal(Object.hasOwn(invoke.props, 'repo_ref'), false)
    ok('event_id/name/type/ts/props/sample/repo_ref 形状完整且分层正确')

    // Step 3: 脱敏校验（键/值/嵌套/截断/超限拒收）
    step(3, '脱敏校验')
    const s = sanitizeProps({
      prompt: 'secret prompt',
      note: 'grape_abcdefghijk',
      nested: { a: 1 },
      arr: [1, 2],
      long: 'x'.repeat(MAX_VALUE_LEN + 10),
      ok: 'plain',
    })
    assert.equal(s.props.prompt, '[redacted]')
    assert.equal(s.props.note, '[redacted]')
    assert.equal(Object.hasOwn(s.props, 'nested'), false)
    assert.equal(Object.hasOwn(s.props, 'arr'), false)
    assert.equal(s.props.long.length, MAX_VALUE_LEN)
    assert.equal(s.props.ok, 'plain')
    const beforeDrop = tr.getStats().dropped
    const tooMany = {}
    for (let i = 0; i < 20; i++) tooMany[`p${i}`] = 'x'.repeat(120)
    assert.equal(tr.track('kit.tool.invoke', tooMany), null)
    assert.equal(tr.getStats().dropped, beforeDrop + 1)
    ok('键/值黑名单 → [redacted]；嵌套整键丢弃；>128 截断；>20 props 拒收计 dropped；>2KB 拒收')

    // Step 4: 传输模拟（本地 http /api/track/collect）+ 无 token 零网络
    step(4, '传输模拟与开关/无 token 校验')
    await tr.flush()
    assert.equal(received.length, 1)
    const req = received[0]
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/api/track/collect')
    assert.equal(req.headers['x-grape-app'], 'grape-kit')
    assert.equal(req.headers['content-type'], 'application/json')
    assert.equal(req.headers.authorization, 'Bearer grape_smoke_fake_token_000')
    assert.equal(req.body.sdk.name, 'grape-kit-track')
    assert.equal(req.body.sdk.schema, 1)
    assert.equal(req.body.app.id, 'grape-kit')
    assert.ok(req.body.device.device_id)
    assert.ok(req.body.device.session_id)
    assert.ok(req.body.batch.length > 0 && req.body.batch.length <= 50)
    assert.equal(req.body.batch.find((e) => e.name === 'kit.tool.invoke').repo_ref, 'acme/demo')
    ok(`POST ${req.url} 202 accepted；头/报文/batch=${req.body.batch.length} 校验通过`)

    // 无 GRAPE_API_TOKEN：静默不上报、零网络、不缓存
    let noTokenCalls = 0
    const noTokenEnv = { ...env }
    delete noTokenEnv.GRAPE_API_TOKEN
    const trNoToken = createTelemetry({
      env: noTokenEnv,
      fetchImpl: async () => { noTokenCalls += 1; return { ok: true, status: 202 } },
      autoStart: false,
      autoFlush: false,
    })
    trNoToken.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    await trNoToken.flush()
    assert.equal(noTokenCalls, 0)
    assert.equal(trNoToken.getStats().pending, 0)
    trNoToken.dispose()
    ok('未配 GRAPE_API_TOKEN：flush 零网络调用、队列清空不缓存不补发')

    // Step 5: kit.voice.submit 发射位（kind/ok 计数，不带正文）
    step(5, 'voice.submit 发射位校验')
    const voiceEv = tr.trackVoiceSubmit({ kind: 'wish', ok: true, body: 'secret voice body', content: 'x' })
    assert.ok(voiceEv)
    assert.equal(voiceEv.name, 'kit.voice.submit')
    assert.equal(voiceEv.type, 'action')
    assert.equal(voiceEv.props.kind, 'wish')
    assert.equal(voiceEv.props.ok, true)
    assert.deepEqual(Object.keys(voiceEv.props).sort(), ['app_version', 'harness', 'kind', 'ok'])
    assert.equal(tr.trackVoiceSubmit({ kind: 'bogus', ok: true }), null)
    assert.equal(tr.trackVoiceSubmit({ kind: 'wish', ok: 'yes' }), null)
    ok('kit.voice.submit 按目录校验 kind/ok 发射，非法值拒绝，不携带 voice 正文')

    tr.dispose()

    // Step 6: 文件凭据通道（env 缺省 → ~/.grape/config.json 的 grape_ Key）
    step(6, '文件凭据通道（env 缺省回落 config.json）')
    const fileHome = mkdtempSync(join(tmpdir(), 'grape-kit-smoke-file-'))
    try {
      mkdirSync(join(fileHome, '.grape'), { recursive: true })
      writeFileSync(join(fileHome, '.grape', 'config.json'), JSON.stringify({ token: 'grape_smoke_file_token_001' }))
      const beforeCount = received.length
      const fileEnv = {
        HOME: fileHome,
        GRAPE_HOME: join(fileHome, '.grape'),
        GRAPE_BASE_URL: base,
      }
      const trFile = createTelemetry({ env: fileEnv, autoStart: false, autoFlush: false })
      trFile.trackToolInvoke({ name: 'grape_list_issues', durationMs: 8, outcome: 'ok', channel: 'native' })
      await trFile.flush()
      assert.equal(received.length, beforeCount + 1)
      const fileReq = received[received.length - 1]
      assert.equal(fileReq.method, 'POST')
      assert.equal(fileReq.url, '/api/track/collect')
      assert.equal(fileReq.headers.authorization, 'Bearer grape_smoke_file_token_001')
      assert.equal(fileReq.body.batch.length, 1)
      assert.equal(fileReq.body.batch[0].name, 'kit.tool.invoke')
      trFile.dispose()
      ok('文件凭据通道 202 accepted（Bearer 文件 grape_ Key，零 GRAPE_API_TOKEN）')

      // 非 grape_ 文件凭据：静默不上报、不缓存不补发
      writeFileSync(join(fileHome, '.grape', 'config.json'), JSON.stringify({ token: 'tk_smoke_session_token_002' }))
      const beforeBad = received.length
      const trBad = createTelemetry({ env: fileEnv, autoStart: false, autoFlush: false })
      trBad.trackToolInvoke({ name: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
      await trBad.flush()
      assert.equal(received.length, beforeBad)
      assert.equal(trBad.getStats().pending, 0)
      trBad.dispose()
      ok('文件凭据非 grape_ Key：零上报、队列清空不缓存不补发')
    } finally {
      rmSync(fileHome, { recursive: true, force: true })
    }

    console.log('\nALL 6 STEPS PASSED')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(home, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})