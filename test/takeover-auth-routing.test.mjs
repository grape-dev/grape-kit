import { test } from 'node:test'
import assert from 'node:assert/strict'
import { api, apiRequest, GrapeApiError, AUTH_SESSION, AUTH_USER, resolveSessionCredentials, resolveUserCredentials, credentialClass } from '../src/api.mjs'
import { findTool } from '../src/tools.mjs'

/* ── Issue #53：按端点分流 tko_ / 用户级 grape_（失败输出 required_auth，不静默回退） ──
 * seam（公开接口）：apiRequest 的显式 auth 选择 + api.takeover* 端点封装 + 工具 native/render。 */

const ISO = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }
const envWith = (patch) => ({ ...ISO, ...patch })

/** 捕获 fetch 调用与 Authorization；responder 可自定义响应 */
function stubFetch(responder = () => ({ status: 200, body: { ok: true } })) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    const r = responder(String(url), opts)
    calls.push({ url: String(url), auth: opts.headers?.Authorization || '', method: opts.method })
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200, headers: { 'content-type': 'application/json' },
    })
  }
  return { calls, restore: () => { globalThis.fetch = orig } }
}

test('A1 credentialClass：tk_/tko_ 判会话级，grape_/JWT 判用户级', () => {
  assert.equal(credentialClass('tk_abc'), 'session')
  assert.equal(credentialClass('tko_abc'), 'session')
  assert.equal(credentialClass('grape_abc'), 'user')
  assert.equal(credentialClass('eyJhbGciOi.jwt.sig'), 'user')
  assert.equal(credentialClass(''), 'none')
})

test('A2 resolveSessionCredentials 只认会话级；resolveUserCredentials 拒绝会话级（不回退）', () => {
  assert.equal(resolveSessionCredentials(envWith({ GRAPE_SESSION_TOKEN: 'tko_x' })).token, 'tko_x')
  assert.equal(resolveSessionCredentials(envWith({ GRAPE_API_TOKEN: 'grape_x' })).token, '')
  assert.equal(resolveUserCredentials(envWith({ GRAPE_API_TOKEN: 'grape_x' })).token, 'grape_x')
  assert.equal(resolveUserCredentials(envWith({ GRAPE_SESSION_TOKEN: 'tko_x', GRAPE_API_TOKEN: 'tko_y' })).token, '', '会话级 token 不得被当作用户级')
})

test('A3 apiRequest(auth=session) 用 GRAPE_SESSION_TOKEN；auth=user 用 GRAPE_API_TOKEN', async () => {
  const s = stubFetch()
  try {
    await apiRequest('POST', '/api/takeover/sessions/x/progress', {
      env: envWith({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: 'tko_sess' }), auth: AUTH_SESSION, body: {},
    })
    await apiRequest('POST', '/api/takeover/sessions/x/finish', {
      env: envWith({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: 'tko_sess' }), auth: AUTH_USER, body: {},
    })
    assert.equal(s.calls[0].auth, 'Bearer tko_sess')
    assert.equal(s.calls[1].auth, 'Bearer grape_user')
  } finally { s.restore() }
})

test('A4 身份不符：session 端点只有用户级 / user 端点只有 tko_ → required_auth，且不发请求（不静默回退）', async () => {
  const s = stubFetch()
  try {
    await assert.rejects(
      apiRequest('POST', '/api/takeover/sessions/x/progress', { env: envWith({ GRAPE_API_TOKEN: 'grape_user' }), auth: AUTH_SESSION, body: {} }),
      (e) => e instanceof GrapeApiError && e.code === 'required_auth' && /required_auth/.test(e.message) && /tko_/.test(e.message + e.hint),
    )
    await assert.rejects(
      apiRequest('POST', '/api/takeover/sessions/x/finish', { env: envWith({ GRAPE_SESSION_TOKEN: 'tko_sess' }), auth: AUTH_USER, body: {} }),
      (e) => e instanceof GrapeApiError && e.code === 'required_auth' && /grape_/.test(e.message + e.hint),
    )
    assert.equal(s.calls.length, 0, '身份不符时不得重试另一身份')
  } finally { s.restore() }
})

test('A5 服务端 403（端点身份边界）同样归为 required_auth，并保留可执行下一步', async () => {
  const s = stubFetch(() => ({ status: 403, body: { ok: false, code: 'forbidden', message: 'repo_session only' } }))
  try {
    await assert.rejects(
      apiRequest('POST', '/api/takeover/sessions/x/progress', { env: envWith({ GRAPE_SESSION_TOKEN: 'tko_sess' }), auth: AUTH_SESSION, body: {} }),
      (e) => e instanceof GrapeApiError && e.code === 'required_auth' && /403/.test(e.message) && e.hint.length > 0,
    )
  } finally { s.restore() }
})

test('A6 端点默认身份：progress/request-finish=tko_；status/abort/finish=用户级', async () => {
  const s = stubFetch(() => ({ status: 200, body: { ok: true, session: { id: 'tkos_1' } } }))
  const env = envWith({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: 'tko_sess' })
  try {
    await api.takeoverProgress('tkos_1', ['m'], 's', { env })
    await api.takeoverRequestFinish('tkos_1', { summary: 's' }, { env })
    await api.takeoverGet('tkos_1', false, { env })
    await api.takeoverAbort('tkos_1', true, 'r', { env })
    await api.takeoverFinish('tkos_1', { outcome: 'completed' }, { env })
    assert.deepEqual(s.calls.map((c) => c.auth), [
      'Bearer tko_sess', 'Bearer tko_sess', 'Bearer grape_user', 'Bearer grape_user', 'Bearer grape_user',
    ])
  } finally { s.restore() }
})

/* ── 工具层：失败必须渲染 required_auth，而不是裸 403/401 ── */

function withEnv(patch, fn) {
  const saved = {
    tok: process.env.GRAPE_API_TOKEN, sess: process.env.GRAPE_SESSION_TOKEN, base: process.env.GRAPE_BASE_URL, auth: process.env.GRAPE_AUTH_FILE,
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of [['GRAPE_API_TOKEN', saved.tok], ['GRAPE_SESSION_TOKEN', saved.sess], ['GRAPE_BASE_URL', saved.base], ['GRAPE_AUTH_FILE', saved.auth]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })
}

test('A7 grape_takeover_progress：只有用户级凭据 → 输出 required_auth（要 tko_），不发请求', async () => {
  const s = stubFetch()
  try {
    await withEnv({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }, async () => {
      const t = findTool('grape_takeover_progress')
      const json = await t.native({ session_id: 'tkos_1', summary: 'done' })
      assert.ok(json.required_auth, '必须返回 required_auth 结构')
      const out = t.render(json)
      assert.match(out, /required_auth/)
      assert.match(out, /tko_/)
      assert.match(out, /GRAPE_SESSION_TOKEN/)
    })
    assert.equal(s.calls.length, 0)
  } finally { s.restore() }
})

test('A8 grape_takeover_finish：正式交回只有 tko_ → 输出 required_auth（要用户级 grape_），不静默改用 tko_ finish', async () => {
  const s = stubFetch()
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }, async () => {
      const t = findTool('grape_takeover_finish')
      const json = await t.native({ session_id: 'tkos_1', summary: 'done', agent_type: 'qa', workspace: '/tmp/x' })
      assert.ok(json.required_auth)
      const out = t.render(json)
      assert.match(out, /required_auth/)
      assert.match(out, /grape_/)
    })
    // 正式交回身份不符时不得发出 finish（request-finish 也不该在这次调用里发）
    assert.equal(s.calls.filter((c) => /\/finish\b/.test(c.url)).length, 0)
  } finally { s.restore() }
})

test('A9 grape_takeover_status：只有 tko_ → required_auth（status 需用户级），render 可读', async () => {
  const s = stubFetch()
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }, async () => {
      const t = findTool('grape_takeover_status')
      const json = await t.native({ session_id: 'tkos_1' })
      assert.ok(json.required_auth)
      assert.match(t.render(json), /grape_/)
    })
    assert.equal(s.calls.length, 0)
  } finally { s.restore() }
})

test('A10 工具矩阵：progress/request-finish 用 tko_、正式 finish 用用户级（身份各就各位）', async () => {
  const s = stubFetch((url) => (/\/finish\b/.test(url)
    ? { status: 200, body: { ok: true, changed: true, next_agent: '', event_status: 'completed' } }
    : { status: 200, body: { ok: true, written: 1 } }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: 'grape_user', GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }, async () => {
      const p = findTool('grape_takeover_progress')
      const pj = await p.native({ session_id: 'tkos_1', summary: '完成一步' })
      assert.ok(!pj.required_auth)
      assert.match(p.render(pj), /进度已回报/)

      const f = findTool('grape_takeover_finish')
      const req = await f.native({ session_id: 'tkos_1', request_only: true, summary: 'done', agent_type: 'qa', workspace: '/tmp/x' })
      assert.ok(!req.required_auth, 'request-finish 用 tko_ 应当可用')

      const done = await f.native({ session_id: 'tkos_1', summary: 'done', agent_type: 'qa', workspace: '/tmp/x' })
      assert.ok(!done.required_auth, '正式 finish 用用户级应当可用')
    })
    const progress = s.calls.find((c) => /\/progress\b/.test(c.url))
    const requestFinish = s.calls.find((c) => /\/request-finish\b/.test(c.url))
    const finish = s.calls.find((c) => /\/finish\b$/.test(c.url))
    assert.equal(progress.auth, 'Bearer tko_sess')
    assert.equal(requestFinish.auth, 'Bearer tko_sess')
    assert.equal(finish.auth, 'Bearer grape_user')
  } finally { s.restore() }
})
/* ── QA 第 5 轮（PR #61）：401 与 403 分流——过期凭据给续期/重开指引，不拼「不要换 token」 ── */

test('A5b 显式会话身份遇到服务端 401 → code=token_expired + tko_ 续期/重开指引（不再并入 required_auth）', async () => {
  const s = stubFetch(() => ({ status: 401, body: { ok: false, code: 'unauthorized', message: 'token expired' } }))
  try {
    await assert.rejects(
      apiRequest('POST', '/api/takeover/sessions/x/progress', { env: envWith({ GRAPE_SESSION_TOKEN: 'tko_expired' }), auth: AUTH_SESSION, body: {} }),
      (e) => {
        assert.equal(e.code, 'token_expired', '401 应是独立的 token 过期 code')
        assert.equal(e.status, 401)
        assert.match(e.hint, /重开接管|续期|grape_takeover_start/, '会话凭据过期应指向重开接管/续期')
        assert.doesNotMatch(e.hint, /不要换 token 重试/, '不得与「不要换 token」拼成矛盾指引')
        assert.doesNotMatch(e.hint, /重置 API Key/, 'tko_ 过期不应劝去重置用户 API Key')
        return true
      },
    )
  } finally { s.restore() }
})

test('A5c 显式用户身份遇到服务端 401 → code=token_expired + 重置 API Key 指引', async () => {
  const s = stubFetch(() => ({ status: 401, body: { ok: false, code: 'unauthorized', message: 'token invalid' } }))
  try {
    await assert.rejects(
      apiRequest('POST', '/api/takeover/sessions/x/finish', { env: envWith({ GRAPE_API_TOKEN: 'grape_expired' }), auth: AUTH_USER, body: {} }),
      (e) => {
        assert.equal(e.code, 'token_expired')
        assert.match(e.hint, /重置 API Key|重新生成 API Key/, '用户级凭据过期应指向重置 API Key')
        assert.doesNotMatch(e.hint, /不要换 token 重试/)
        return true
      },
    )
  } finally { s.restore() }
})
