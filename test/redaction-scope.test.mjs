import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { MASKED_TOKEN, redactSecrets, fallbackJson } from '../src/render.mjs'
import { TOOL_NAMES, findTool } from '../src/tools.mjs'

/* ── Issue #105 打回修复（Spec-2）：脱敏收窄，不误伤工具名与非敏感字段 ── */

test('#105 脱敏不误伤工具名：错误指引里的 grape_* 工具名保留，真实 token 仍 *******', () => {
  const hints = [
    '用 grape_takeover_start 重开接管',
    '再用 grape_git_credential 换券；审核决策用 grape_review_pass / grape_review_reject',
    '查询用 grape_get_issue_events 与 grape_list_scenes，恢复用 grape_resume_issue',
  ]
  for (const h of hints) {
    assert.equal(redactSecrets(h), h, `工具指引不得被抹除：${redactSecrets(h)}`)
  }
  for (const name of TOOL_NAMES) {
    if (!name.startsWith('grape_')) continue
    assert.equal(redactSecrets(`调用 ${name} 继续`), `调用 ${name} 继续`, `工具名 ${name} 不得被脱敏`)
  }
  const secretOut = redactSecrets('上游拒绝 grape_AbC123-def456_789 / tko_abcdef1234567890 / tk_worker_12345')
  for (const s of ['grape_AbC123', 'tko_abcdef', 'tk_worker_12345']) {
    assert.ok(!secretOut.includes(s), `真实凭据仍应抹除：${s} -> ${secretOut}`)
  }
  assert.ok(secretOut.includes(MASKED_TOKEN), secretOut)
})

test('#105 非敏感字段不误伤：token_expires_at / tokenMaterialization / takeover_token_path 等保留', () => {
  const data = {
    token_expires_at: 1767225600,
    tokenMaterialization: { status: 'ok', path: '/tmp/a' },
    takeover_token_path: '/tmp/b',
    token_status: 'active',
    token_ttl: 3600,
    token_type: 'bearer',
    GRAPE_SESSION_TOKEN: 'tko_live_secret_1',
    token: 'grape_live_key_12345',
    nested: { password: 'pw-123', hint: '调用 grape_takeover_start 重开' },
  }
  const out = redactSecrets(data)
  assert.equal(out.token_expires_at, 1767225600)
  assert.deepEqual(out.tokenMaterialization, { status: 'ok', path: '/tmp/a' })
  assert.equal(out.takeover_token_path, '/tmp/b')
  assert.equal(out.token_status, 'active')
  assert.equal(out.token_ttl, 3600)
  assert.equal(out.token_type, 'bearer')
  assert.equal(out.GRAPE_SESSION_TOKEN, MASKED_TOKEN)
  assert.equal(out.token, MASKED_TOKEN)
  assert.equal(out.nested.password, MASKED_TOKEN)
  assert.equal(out.nested.hint, '调用 grape_takeover_start 重开')

  const fb = fallbackJson(data)
  assert.ok(fb.includes('1767225600'), `fallbackJson 不得丢失到期 epoch：${fb}`)
  assert.ok(fb.includes('/tmp/a') && fb.includes('/tmp/b'), `fallbackJson 不得丢失物化/凭据路径：${fb}`)
  assert.ok(fb.includes('grape_takeover_start'), `fallbackJson 不得抹除工具名：${fb}`)
  assert.ok(!fb.includes('tko_live_secret_1') && !fb.includes('grape_live_key_12345'), fb)
})

test('#105 _lib post 保留非敏感字段与工具名，敏感值仍脱敏且保留长度上限', async () => {
  const { post } = await import('../skills/grape-remote/scripts/takeover/_lib.mjs')
  const leaked = 'tko_response_secret_123456'
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      ok: true,
      GRAPE_SESSION_TOKEN: leaked,
      token_expires_at: 1767225600,
      tokenMaterialization: { status: 'ok', path: '/tmp/a' },
      takeover_token_path: '/tmp/b',
      hint: '用 grape_git_credential 换券后重试',
      message: 'err tk_other_secret_9 Bearer abc.def',
      pad: 'p'.repeat(3000),
    }))
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port
  const logs = []
  const orig = console.log
  console.log = (...args) => logs.push(args.join(' '))
  try {
    await post('/x', {}, { token: leaked, base: `http://127.0.0.1:${port}` }, 'LABEL')
  } finally {
    console.log = orig
    await new Promise((resolve) => srv.close(resolve))
  }
  const out = logs.join('\n')
  assert.ok(out.includes('1767225600'), `不得丢失 token_expires_at：${out}`)
  assert.ok(out.includes('/tmp/a') && out.includes('/tmp/b'), `不得丢失物化/凭据路径：${out}`)
  assert.ok(out.includes('grape_git_credential'), `不得抹除工具名：${out}`)
  for (const s of [leaked, 'tk_other_secret_9', 'abc.def']) assert.ok(!out.includes(s), `输出不得含 ${s}`)
  assert.ok(out.length < 2500, '仍应截断到 2000 字附近')
})

/* ── Issue #105 打回修复（Spec-3）：常规展示出口（成功 render / detail 错误分支 / apiUpload）统一脱敏 ── */

test('#105 常规 render 错误分支统一脱敏：takeover_start/finish/abort 与 create_pull 的 detail 不回显 token', () => {
  const secret = 'tk_detail_secret_123456'
  const cases = [
    ['grape_takeover_start', { detail: `拒绝 ${secret}，用 grape_takeover_start 重试` }],
    ['grape_takeover_finish', { detail: `拒绝 ${secret}，用 grape_takeover_finish 重试` }],
    ['grape_takeover_abort', { detail: `拒绝 ${secret}，用 grape_takeover_abort 重试` }],
    ['grape_create_pull', { detail: `拒绝 ${secret}，用 grape_create_pull 重试` }],
    ['grape_create_pull', { error: `拒绝 ${secret}，用 grape_create_pull 重试` }],
  ]
  for (const [name, json] of cases) {
    const tool = findTool(name)
    const out = tool.render(json)
    assert.ok(!out.includes(secret), `${name} render 不得回显 token：${out}`)
    assert.ok(out.includes(MASKED_TOKEN), `${name} 应以 ******* 呈现：${out}`)
    assert.ok(out.includes(name), `${name} render 应保留工具名指引：${out}`)
  }
})