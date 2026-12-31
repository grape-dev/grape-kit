import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { resolveCredentials, apiRequest, apiUpload, GrapeApiError, waitTaskNative, api, getBaseUrl, normalizeBaseUrl, DEFAULT_BASE_URL, grapeHome, readAuthChannel, npxCacheRoot, AGENT_TYPES, health, CLIENT_CAPABILITIES, CAP_SKILLS_MULTI, CAP_REVIEW_DECIDE, GRAPE_APP_ID, GRAPE_APP_VERSION } from '../src/api.mjs'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

test('凭据解析优先级：env > auth file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-api-'))
  try {
    const cfg = join(dir, 'config.json')
    const ISO = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }  // 屏蔽宿主机真实 ~/.grape/config.json
    writeFileSync(cfg, '{"token":"grape_from_file","base_url":"https://from-file.example"}')
    // ① 无 env → 文件
    const byFile = resolveCredentials({ ...ISO, GRAPE_AUTH_FILE: cfg })
    assert.equal(byFile.token, 'grape_from_file')
    assert.equal(byFile.baseUrl, 'https://from-file.example')
    // ② env 优先于文件
    const byEnv = resolveCredentials({ ...ISO, GRAPE_AUTH_FILE: cfg, GRAPE_API_TOKEN: 'grape_from_env', GRAPE_BASE_URL: 'https://from-env' })
    assert.equal(byEnv.token, 'grape_from_env')
    assert.equal(byEnv.baseUrl, 'https://from-env')
    // ③ 都没有 → 空 token
    const none = resolveCredentials({ ...ISO })
    assert.equal(none.token, '')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('凭据缺失时 apiRequest 抛 401 带指引', async () => {
  await assert.rejects(
    apiRequest('GET', '/api/issues/mine', { env: { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' } }),
    (e) => e instanceof GrapeApiError && e.status === 401 && /GRAPE_API_TOKEN|config\.json/.test(e.message),
  )
})

test('无凭据时 cancel_issue 的 run 走 native 401（不静默编造结果）', async () => {
  const savedAuthFile = process.env.GRAPE_AUTH_FILE
  const savedToken = process.env.GRAPE_API_TOKEN
  process.env.GRAPE_AUTH_FILE = '/nonexistent/gk-test-auth.json'   // 隔离宿主凭据
  delete process.env.GRAPE_API_TOKEN
  try {
    const { findTool } = await import('../src/tools.mjs')
    const t = findTool('grape_cancel_issue')
    await assert.rejects(
      t.run({ owner: 'a', repo: 'b', number: 1 }, { runGrape: null, apiModule: api }),
      (e) => e.status === 401,
    )
  } finally {
    if (savedAuthFile) process.env.GRAPE_AUTH_FILE = savedAuthFile; else delete process.env.GRAPE_AUTH_FILE
    if (savedToken) process.env.GRAPE_API_TOKEN = savedToken
  }
})

test('Issue #58：worker_onboard 不调用凭据创建接口（native/CLI 均为 0 次）', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  let apiCalls = 0
  let cliCalls = 0
  const ok = await t.run({ device_name: 'probe' }, {
    runGrape: async () => { cliCalls += 1; return { json: { token: 'rta_x' } } },
    apiModule: { workerCredentialCreate: async () => { apiCalls += 1; return { token: 'rta_ok' } } },
  })
  assert.equal(ok.onboard, 'ready')
  assert.equal(apiCalls, 0, '不得调用 workerCredentialCreate')
  assert.equal(cliCalls, 0, '不得走 CLI 代建凭据')
  assert.equal(ok.credential_name, 'probe')
  assert.equal(ok.scope, 'user')
  assert.match(ok.install_command, /--server \S+ --device probe/)
  assert.match(ok.install_command, /<TOKEN>/)
  assert.ok(!JSON.stringify(ok).includes('rta_'), '输出不得含 rta_ 明文')

  let calls2 = 0
  const ok2 = await t.run({ device_name: 'probe' }, {
    runGrape: null,
    apiModule: { workerCredentialCreate: async () => { calls2 += 1; return { token: 'rta_ok' } } },
  })
  assert.equal(ok2.onboard, 'ready')
  assert.equal(calls2, 0)

  const def = await t.run({}, {})
  assert.match(def.credential_name, /^grape-kit-/)
})

test('Issue #58：onboard schema 支持 scope/repo_key（默认 user），repo scope 预填 repo_key', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  assert.deepEqual(t.schema.properties.scope.enum, ['user', 'repo'])
  assert.equal(t.schema.properties.scope.default, 'user')
  assert.equal(t.schema.properties.repo_key.type, 'string')
  const r = await t.run({ device_name: 'probe', scope: 'repo', repo_key: 'gitcode:acme/demo' }, {})
  assert.equal(r.onboard, 'ready')
  assert.equal(r.scope, 'repo')
  assert.equal(r.repo_key, 'gitcode:acme/demo')
  const out = t.render(r)
  assert.match(out, /repo/)
  assert.match(out, /gitcode:acme\/demo/)
})

test('Issue #58：onboard 输出 WebUI 创建指引、user-scope 边界与 global Admin 指引', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  const r = await t.run({ device_name: 'probe' }, {})
  const out = t.render(r)
  assert.match(out, /WebUI/)
  assert.match(out, /probe/)
  assert.match(out, /Admin 控制台/, 'global 凭据应指引到 Admin 控制台')
  assert.match(out, /user scope|user-scope/, '应说明 user-scope 边界')
  assert.ok(!/查看.*token/.test(out), '不得给出创建后到凭据页查看 token 的不可取回指引')
  assert.match(out, /grape settings runtime credentials|凭据页/, '应列出吊销入口')
})

test('Issue #58：onboard 失败路径仍列凭据名与吊销入口，并给出下一步', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  for (const args of [{ device_name: 'probe', scope: 'bad' }, { device_name: 'probe', scope: 'repo' }]) {
    const r = await t.run(args, {})
    assert.equal(r.onboard, false)
    assert.equal(r.credential_name, 'probe')
    assert.ok(r.revoke_entry, '失败路径需吊销入口')
    const out = t.render(r)
    assert.match(out, /probe/)
    assert.match(out, /吊销/)
  }
})

test('F10 回归：onboard 命令必须带 --server', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  const out = t.render({
    onboard: 'ready', device: 'x',
    install_command: 'curl -sSL https://www.grapedev.cn/api/runtime/install | bash -s -- --token rta_x --server https://www.grapedev.cn --device x',
    note: '',
  })
  assert.match(out, /--server https:\/\/www\.grapedev\.cn/)
})

test('waitTaskNative 轮询到终态', async () => {
  let n = 0
  const orig = api.taskStatus
  api.taskStatus = async () => { n += 1; return n < 2 ? { seq: 1, status: 'running' } : { seq: 1, status: 'completed' } }
  try {
    const r = await waitTaskNative(1, { timeoutSec: 5, intervalSec: 0.01 })
    assert.equal(r.json.status, 'completed')
    assert.equal(r.polls, 2)
  } finally { api.taskStatus = orig }
})

test('#2-2 回归：search 响应 {events:[...]} 正确渲染 + type 枚举', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_search')
  assert.deepEqual(t.schema.properties.type.enum, ['all', 'event', 'repo', 'agent'])
  const out = t.render({ events: [{ seq: 1, title: '相册', repo_key: 'gitcode:a/b', event_type: 'a2a_event' }] })
  assert.match(out, /相册/)
  assert.match(out, /gitcode:a\/b/)
  const empty = t.render({ events: [] })
  assert.match(empty, /（空）|json/)  // 空结果不崩
})

test('#1-3 回归：resume 后自动复核，返回 verified_stage', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_resume_issue')
  const r = await t.run({ owner: 'a', repo: 'b', number: 5 }, { runGrape: null, apiModule: {
    issueDetail: async () => ({ issue_id: 99 }),
    resumeIssue: async () => ({ ok: true }),
    issuePipeline: async () => ({ stage: 'issue', task_status: 'processing' }),
  } })
  assert.equal(r.verified_stage, 'issue')
  assert.match(r.verify_note, /resume 已生效/)
})

test('#1-1 回归：cancel 描述含三选决策门', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const d = findTool('grape_cancel_issue').description
  assert.match(d, /终止.*整条流水线/)
  assert.match(d, /让渡接管/)
  assert.match(d, /未选择不得执行/)
})

test('#2-5 回归：wait 超时返回复查引导', async () => {
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_wait_task')
  const out = t.render({ seq: 85, status: 'running', polls: 100, timedOut: true })
  assert.match(out, /grape_get_task_status/)
  assert.match(out, /别死等/)
})

/* ── Issue #17：地址单一事实源 getBaseUrl() + trigger agent 透传 ── */

test('getBaseUrl 优先级：env > ~/.grape/config.json > 默认', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-base-'))
  try {
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, JSON.stringify({ token: 't', base_url: 'https://file.example' }))
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg, GRAPE_BASE_URL: 'https://env.example' }), 'https://env.example')
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg }), 'https://file.example')
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: join(dir, 'missing.json') }), 'https://www.grapedev.cn/')
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: join(dir, 'missing.json') }), DEFAULT_BASE_URL, '无 env/文件时返回精确默认值')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#104 DEFAULT_BASE_URL / normalizeBaseUrl：trim、多余尾斜杠、/app 与边界', () => {
  assert.equal(DEFAULT_BASE_URL, 'https://www.grapedev.cn/')
  assert.equal(normalizeBaseUrl('  https://example.com///  '), 'https://example.com', 'trim + 去多余尾斜杠')
  assert.equal(normalizeBaseUrl('https://example.com/'), 'https://example.com', '单尾斜杠归一化')
  assert.equal(normalizeBaseUrl('https://example.com/app'), 'https://example.com', '去结尾 /app')
  assert.equal(normalizeBaseUrl('https://example.com/app/'), 'https://example.com', '去 /app 与尾斜杠')
  assert.equal(normalizeBaseUrl('https://example.com/prefix/app///'), 'https://example.com/prefix', '只去结尾 /app，保留其余路径')
  assert.equal(normalizeBaseUrl('   '), '', '空白归一为空串')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000', '本地实例地址同样归一化')
})

test('Issue #20 GRAPE_HOME 覆盖文件通道路径（测试隔离 + 自部署）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-home-'))
  try {
    mkdirSync(join(dir, '.grape'), { recursive: true })
    writeFileSync(join(dir, '.grape', 'config.json'), JSON.stringify({ token: 'grape_home', base_url: 'https://home.example' }))
    // 无 GRAPE_AUTH_FILE 时，文件通道应落在 GRAPE_HOME/config.json
    const env = { GRAPE_HOME: join(dir, '.grape') }
    assert.equal(resolveCredentials(env).token, 'grape_home')
    assert.equal(resolveCredentials(env).source, `file:${join(dir, '.grape', 'config.json')}`)
    assert.equal(resolveCredentials(env).sourceKind, 'file', 'sourceKind 结构化标注命中档（doctor 据此渲染，不做字符串反推）')
    assert.equal(getBaseUrl(env), 'https://home.example')
    // GRAPE_AUTH_FILE 显式指定优先级高于 GRAPE_HOME 默认路径
    const explicit = join(dir, 'explicit.json')
    writeFileSync(explicit, JSON.stringify({ token: 'grape_explicit' }))
    assert.equal(resolveCredentials({ ...env, GRAPE_AUTH_FILE: explicit }).token, 'grape_explicit')
    // sourceKind 三档结构化（QA 判断项：priorityChecks 不得用字符串反推命中档）
    assert.equal(resolveCredentials({ GRAPE_API_TOKEN_ONCE: 'grape_once', GRAPE_API_TOKEN: 'grape_env' }).sourceKind, 'runtime')
    assert.equal(resolveCredentials({ GRAPE_API_TOKEN: 'grape_env' }).sourceKind, 'env')
    assert.equal(resolveCredentials({ GRAPE_AUTH_FILE: '/nonexistent/gk-none.json' }).sourceKind, '')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── QA 复审（PR #11）P2：GRAPE_HOME 表达式与 config.json 解析单源化 ── */

test('QA#P2 grapeHome 单源导出：GRAPE_HOME 覆盖 + 默认 ~/.grape（全文唯一实现）', () => {
  assert.equal(grapeHome({ GRAPE_HOME: '  ' }), join(homedir(), '.grape'), '空白 GRAPE_HOME 视为未设置')
  assert.equal(grapeHome({ GRAPE_HOME: '/custom/grape' }), '/custom/grape')
  assert.equal(grapeHome({}), join(homedir(), '.grape'))
})

/* ── QA 复审（合入后 dev 基线）win32 盲区：_npx 缓存路径按平台分流（%LocalAppData%） ── */

test('QA#win32 npxCacheRoot：Windows 走 %LocalAppData%\\npm-cache\\_npx（LOCALAPPDATA 缺省回落 homedir），POSIX 走 ~/.npm/_npx', () => {
  assert.equal(npxCacheRoot({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32'), join('C:\\Users\\u\\AppData\\Local', 'npm-cache', '_npx'), 'Windows npm 缓存实际在 %LocalAppData%\\npm-cache\\_npx')
  assert.equal(npxCacheRoot({}, 'win32'), join(join(homedir(), 'AppData', 'Local'), 'npm-cache', '_npx'), 'LOCALAPPDATA 缺省回落 homedir/AppData/Local')
  assert.equal(npxCacheRoot({}, 'linux'), join(homedir(), '.npm', '_npx'), 'POSIX 保持 ~/.npm/_npx')
  assert.equal(npxCacheRoot({}, 'darwin'), join(homedir(), '.npm', '_npx'), 'macOS 与 POSIX 同路径')
})

test('QA#P2 readAuthChannel 单源解析：GRAPE_AUTH_FILE 优先 / BOM 剥除 / 解析失败只置标志不透传原文', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-authch-'))
  try {
    const cfg = join(dir, 'auth.json')
    writeFileSync(cfg, '\uFEFF' + JSON.stringify({ token: 'grape_x', base_url: 'https://a.example' }))
    const ok = readAuthChannel({ GRAPE_AUTH_FILE: cfg })
    assert.equal(ok.cfg.token, 'grape_x', 'BOM 应被剥除')
    assert.equal(ok.exists, true)
    assert.equal(ok.parseError, false)

    const home = join(dir, '.grape')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'config.json'), JSON.stringify({ token: 'grape_home' }))
    const fallback = readAuthChannel({ GRAPE_HOME: home })
    assert.equal(fallback.cfg.token, 'grape_home', '无 GRAPE_AUTH_FILE 时回落 GRAPE_HOME/config.json')
    assert.equal(fallback.authFile, join(home, 'config.json'))

    const broken = join(dir, 'broken.json')
    // 多行非 JSON = 坏文件（单行纯 token 自 #106 起是受支持的文本形态，不再当坏文件）
    writeFileSync(broken, '{"token":"grape_leak_me"\nstill-not-json\n')
    const fail = readAuthChannel({ GRAPE_AUTH_FILE: broken })
    assert.equal(fail.parseError, true, '解析失败应置 parseError 标志')
    assert.equal(fail.cfg, null)
    // 契约：不携带 e.message（JSON.parse 报错含文件原文，凭据文件会因此泄露片段）
    assert.deepEqual(Object.keys(fail).sort(), ['authFile', 'cfg', 'exists', 'parseError'])

    const missing = readAuthChannel({ GRAPE_AUTH_FILE: join(dir, 'nope.json') })
    assert.equal(missing.exists, false)
    assert.equal(missing.cfg, null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('getBaseUrl 支持 baseUrl 驼峰别名与 BOM 文件通道', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-base-'))
  try {
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, '\uFEFF' + JSON.stringify({ token: 't', baseUrl: 'https://camel.example/app/' }))
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg }), 'https://camel.example')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#104 getBaseUrl 对 env/文件值归一化：尾斜杠、空白与 /app 去尾', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-base-norm-'))
  try {
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, JSON.stringify({ token: 't', base_url: '  https://file.example/app/  ' }))
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg }), 'https://file.example')
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg, GRAPE_BASE_URL: '  https://env.example/// ' }), 'https://env.example')
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: cfg, GRAPE_BASE_URL: '   ' }), 'https://file.example', '空白 env 回落文件通道')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#104 apiRequest / apiUpload 请求 URL 不出现 //api（尾斜杠/空白/app 走归一化）', async () => {
  const origFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_fake', GRAPE_BASE_URL: '  https://unit.example/app/// ' }
  try {
    await apiRequest('GET', '/api/issues/mine', { env })
    const fd = new FormData()
    fd.append('file', new Blob(['x'], { type: 'text/plain' }), 'x.txt')
    await apiUpload('/api/skills/upload', fd, { env })
    assert.equal(seen.length, 2)
    for (const u of seen) {
      assert.ok(!u.includes('//api'), `请求 URL 不得出现 //api: ${u}`)
      assert.match(u, /^https:\/\/unit\.example\/api\//)
    }
  } finally { globalThis.fetch = origFetch }
})

test('triggerPipeline agent：默认 vod / 指定 qa 透传 / 非法值可读错误', async () => {
  const origFetch = globalThis.fetch
  const saved = { tok: process.env.GRAPE_API_TOKEN, base: process.env.GRAPE_BASE_URL, auth: process.env.GRAPE_AUTH_FILE }
  let captured = null
  globalThis.fetch = async (url, opts) => {
    captured = { url: String(url), method: opts.method, body: JSON.parse(opts.body) }
    return new Response(JSON.stringify({ seq: 90, agent: captured.body.agent, status: 'running' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  process.env.GRAPE_API_TOKEN = 'grape_fake'
  process.env.GRAPE_BASE_URL = 'https://env.example'
  delete process.env.GRAPE_AUTH_FILE
  try {
    assert.deepEqual(AGENT_TYPES, ['vod', 'issue', 'coding', 'qa', 'sre'])
    await api.triggerPipeline('acme', 'demo', 12, '')
    assert.equal(captured.body.agent, 'vod', '不传 agent 时缺省 vod')
    assert.match(captured.url, /\/api\/a2a$/)
    await api.triggerPipeline('acme', 'demo', 12, '', 'qa')
    assert.equal(captured.body.agent, 'qa', 'agent 必须透传到 POST /api/a2a')
    await assert.rejects(
      api.triggerPipeline('acme', 'demo', 12, '', 'nope'),
      (e) => e instanceof GrapeApiError && /非法 agent/.test(e.message) && /vod/.test(e.message),
    )
  } finally {
    globalThis.fetch = origFetch
    if (saved.tok === undefined) delete process.env.GRAPE_API_TOKEN; else process.env.GRAPE_API_TOKEN = saved.tok
    if (saved.base === undefined) delete process.env.GRAPE_BASE_URL; else process.env.GRAPE_BASE_URL = saved.base
    if (saved.auth === undefined) delete process.env.GRAPE_AUTH_FILE; else process.env.GRAPE_AUTH_FILE = saved.auth
  }
})

test('Issue #17：worker_onboard 地址与 getBaseUrl() 同源（env / 文件通道，无需 GRAPE_BASE_URL）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-onboard-'))
  const cfg = join(dir, 'config.json')
  writeFileSync(cfg, JSON.stringify({ token: 'grape_file', base_url: 'https://file.example' }))
  const saved = { tok: process.env.GRAPE_API_TOKEN, base: process.env.GRAPE_BASE_URL, auth: process.env.GRAPE_AUTH_FILE }
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_worker_onboard')
  const apiModule = { workerCredentialCreate: async () => ({ token: 'rta_x' }) }
  try {
    // 文件通道：只有 token+base_url，没有 GRAPE_BASE_URL
    process.env.GRAPE_AUTH_FILE = cfg
    delete process.env.GRAPE_BASE_URL
    delete process.env.GRAPE_API_TOKEN
    const byFile = await t.run({ device_name: 'probe' }, { runGrape: null, apiModule })
    assert.match(byFile.install_command, /curl -sSL https:\/\/file\.example\/api\/runtime\/install/)
    assert.match(byFile.install_command, /--server https:\/\/file\.example/)

    // env 通道：显式 GRAPE_BASE_URL 优先
    process.env.GRAPE_BASE_URL = 'https://env.example'
    const byEnv = await t.run({ device_name: 'probe' }, { runGrape: null, apiModule })
    assert.match(byEnv.install_command, /--server https:\/\/env\.example/)
    assert.equal(getBaseUrl(), 'https://env.example')
  } finally {
    if (saved.tok === undefined) delete process.env.GRAPE_API_TOKEN; else process.env.GRAPE_API_TOKEN = saved.tok
    if (saved.base === undefined) delete process.env.GRAPE_BASE_URL; else process.env.GRAPE_BASE_URL = saved.base
    if (saved.auth === undefined) delete process.env.GRAPE_AUTH_FILE; else process.env.GRAPE_AUTH_FILE = saved.auth
    rmSync(dir, { recursive: true, force: true })
  }
})


/* ── Issue #32：/api/health 握手封装 ── */

function serveHealth(handler) {
  return new Promise((resolve) => {
    const srv = createServer(handler)
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }))
  })
}

test('health：404 不抛错，返回 reachable=false', async () => {
  const { srv, port } = await serveHealth((req, res) => { res.writeHead(404); res.end('') })
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_fake', GRAPE_BASE_URL: `http://127.0.0.1:${port}` }
  try {
    const r = await health({ env })
    assert.equal(r.reachable, false)
    assert.equal(r.status, 404)
  } finally { srv.close() }
})

test('health：上报 client_capabilities 头并返回服务端能力', async () => {
  let clientHeader = ''
  const { srv, port } = await serveHealth((req, res) => {
    clientHeader = String(req.headers['x-grape-client-capabilities'] || '')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ version: '2.0.0', capabilities: ['skills.multi'] }))
  })
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_fake', GRAPE_BASE_URL: `http://127.0.0.1:${port}` }
  try {
    const r = await health({ env })
    assert.equal(r.version, '2.0.0')
    assert.match(clientHeader, /skills\.multi=true/)
    assert.match(clientHeader, /review\.decide=true/)
    assert.equal(CLIENT_CAPABILITIES['skills.multi'], true)
    assert.equal(CLIENT_CAPABILITIES['review.decide'], true)
  } finally { srv.close() }
})

test('能力名常量单源：CLIENT_CAPABILITIES 复用 CAP_* 常量，不与 capabilities 门禁漂移', () => {
  assert.equal(CAP_SKILLS_MULTI, 'skills.multi')
  assert.equal(CAP_REVIEW_DECIDE, 'review.decide')
  assert.deepEqual(CLIENT_CAPABILITIES, { [CAP_SKILLS_MULTI]: true, [CAP_REVIEW_DECIDE]: true })
})

/* ── Issue #39 QA 复审（PR !37）：skillDownload 端点封装——binary 通道 / timeoutMs 透传 / 403 下一步 ── */

test('skillDownload：URL/凭据/repo 透传，OBS 短签形态（{url, expires_in}）回对象', async () => {
  const origFetch = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, opts = {}) => {
    captured = { url: String(url), auth: opts.headers?.Authorization || '' }
    return new Response(JSON.stringify({ url: 'https://obs.example.test/s.zip', expires_in: 600 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_user_level', GRAPE_BASE_URL: 'https://unit.example' }
  try {
    const r = await api.skillDownload('skill-9', 'o/r', env)
    assert.deepEqual(r, { url: 'https://obs.example.test/s.zip', expires_in: 600 })
    assert.match(captured.url, /^https:\/\/unit\.example\/api\/skills\/by-id\/skill-9\/download/, '端点路径与 baseUrl 必须按入参拼接')
    assert.ok(captured.url.includes('repo=o%2Fr'), 'repo 上下文必须作为 query 透传（repo scope 技能过滤）')
    assert.equal(captured.auth, 'Bearer grape_user_level')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('skillDownload：非 OBS 形态直出 zip 二进制 → binary 通道回 Buffer（zipSourceOf 二进制分支可达）', async () => {
  const origFetch = globalThis.fetch
  const zipBytes = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(64)])
  globalThis.fetch = async () => new Response(new Uint8Array(zipBytes), {
    status: 200, headers: { 'content-type': 'application/zip' },
  })
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_user_level', GRAPE_BASE_URL: 'https://unit.example' }
  try {
    const r = await api.skillDownload('skill-9', '', env)
    assert.ok(Buffer.isBuffer(r), '二进制 zip 响应必须原样回 Buffer，不得走 JSON 解析吞掉')
    assert.equal(r.subarray(0, 2).toString('latin1'), 'PK')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('skillDownload：timeoutMs 透传（与 zip 拉取同旋钮对齐，不再吃 apiRequest 30s 默认）', async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, opts = {}) =>
    new Promise((_, reject) => opts.signal?.addEventListener('abort', () =>
      reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))))
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'grape_user_level', GRAPE_BASE_URL: 'https://unit.example' }
  const t0 = Date.now()
  try {
    await assert.rejects(
      api.skillDownload('skill-9', '', env, 100),
      (e) => e instanceof GrapeApiError && /请求超时（>0s）/.test(e.message),
    )
    assert.ok(Date.now() - t0 < 5_000, '端点调用必须吃到传入的 timeoutMs（100ms），不得回落 30s 默认')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('skillDownload 403：hint 指向用户级凭据/转 inline-zip_url（scope=user_only，不得误报 session_only）', async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, code: 'forbidden', message: '技能下载只接受用户级凭据' }), {
    status: 403, headers: { 'content-type': 'application/json' },
  })
  const env = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_API_TOKEN: 'tko_session_scope', GRAPE_BASE_URL: 'https://unit.example' }
  try {
    await assert.rejects(
      api.skillDownload('skill-9', '', env),
      (e) => e instanceof GrapeApiError && e.status === 403
        && /用户级 grape_ 凭据/.test(e.hint) && /inline\/zip_url/.test(e.hint) && !/session_only/.test(e.hint),
    )
  } finally {
    globalThis.fetch = origFetch
  }
})

/* ── Issue #101：API / multipart 统一 app/版本/契约头 + 有值/省略/覆盖路径 ── */

test('Issue #101 apiRequest：统一 app/版本头 + 注入契约头 trim/截断，省略路径不影响请求', async () => {
  let captured = null
  const { srv, port } = await new Promise((resolve) => {
    const s = createServer((req, res) => {
      captured = { url: req.url, method: req.method, headers: req.headers }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    s.listen(0, '127.0.0.1', () => resolve({ srv: s, port: s.address().port }))
  })
  const home = mkdtempSync(join(tmpdir(), 'gk-api-101-'))
  const env = {
    GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json',
    GRAPE_API_TOKEN: 'grape_fake_header_token',
    GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
    GRAPE_HOME: join(home, '.grape'),
  }
  try {
    const r = await apiRequest('GET', '/api/issues/mine', { env, contractVersion: '  2.3.1a1  ' })
    assert.deepEqual(r, { ok: true })
    assert.equal(captured.headers['x-grape-app'], GRAPE_APP_ID)
    assert.equal(captured.headers['x-grape-app-version'], GRAPE_APP_VERSION)
    assert.equal(captured.headers['x-grape-contract-version'], '2.3.1a1')

    const overlong = await apiRequest('GET', '/api/issues/mine', { env, contractVersion: 'v'.repeat(80) })
    assert.deepEqual(overlong, { ok: true })
    assert.equal(captured.headers['x-grape-contract-version'].length, 64)

    const omitted = await apiRequest('GET', '/api/issues/mine', { env })
    assert.deepEqual(omitted, { ok: true })
    assert.equal(captured.headers['x-grape-app'], GRAPE_APP_ID)
    assert.equal(captured.headers['x-grape-app-version'], GRAPE_APP_VERSION)
    assert.equal(captured.headers['x-grape-contract-version'], undefined, '无契约版本来源时应省略该头')

    mkdirSync(env.GRAPE_HOME, { recursive: true })
    writeFileSync(join(env.GRAPE_HOME, 'openapi-2.3.1a1.json'), JSON.stringify({ info: { version: ' 2.3.1a1 ' } }))
    await apiRequest('GET', '/api/issues/mine', { env })
    assert.equal(captured.headers['x-grape-contract-version'], '2.3.1a1', '共享 ~/.grape OpenAPI 缓存应生效')

    await apiRequest('GET', '/api/issues/mine', {
      env,
      headers: {
        'x-grape-app': 'custom-app',
        'x-grape-app-version': '9.9.9',
        'X-Grape-Contract-Version': 'override-contract',
      },
    })
    assert.equal(captured.headers['x-grape-app'], 'custom-app', 'opts.headers 仍可覆盖 app 头')
    assert.equal(captured.headers['x-grape-app-version'], '9.9.9', 'opts.headers 仍可覆盖版本头')
    assert.equal(captured.headers['x-grape-contract-version'], 'override-contract', 'opts.headers 仍可覆盖契约头')
  } finally {
    srv.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('Issue #101 apiUpload：multipart 统一 app/版本/契约头，省略与覆盖路径同源', async () => {
  let captured = null
  const { srv, port } = await new Promise((resolve) => {
    const s = createServer((req, res) => {
      captured = { url: req.url, headers: req.headers }
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    s.listen(0, '127.0.0.1', () => resolve({ srv: s, port: s.address().port }))
  })
  const home = mkdtempSync(join(tmpdir(), 'gk-api-up-101-'))
  const env = {
    GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json',
    GRAPE_API_TOKEN: 'grape_fake_upload_token',
    GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
    GRAPE_HOME: join(home, '.grape'),
  }
  try {
    const fd = new FormData()
    fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
    const r = await apiUpload('/api/skills/upload', fd, { env, contractVersion: ' 2.3.1a1 ' })
    assert.deepEqual(r, { ok: true })
    assert.equal(captured.headers['x-grape-app'], GRAPE_APP_ID)
    assert.equal(captured.headers['x-grape-app-version'], GRAPE_APP_VERSION)
    assert.equal(captured.headers['x-grape-contract-version'], '2.3.1a1')
    assert.equal(captured.headers['content-type'].startsWith('multipart/form-data; boundary='), true, 'boundary 仍由 fetch 自动生成')

    const fd2 = new FormData()
    fd2.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
    await apiUpload('/api/skills/upload', fd2, { env })
    assert.equal(captured.headers['x-grape-contract-version'], undefined, '无契约版本来源时应省略契约头')

    const fd3 = new FormData()
    fd3.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
    await apiUpload('/api/skills/upload', fd3, {
      env,
      headers: { 'x-grape-app': 'custom-app', 'X-Grape-Contract-Version': 'override-contract' },
    })
    assert.equal(captured.headers['x-grape-app'], 'custom-app', 'opts.headers 仍可覆盖 app 头')
    assert.equal(captured.headers['x-grape-contract-version'], 'override-contract', 'opts.headers 仍可覆盖契约头')
  } finally {
    srv.close()
    rmSync(home, { recursive: true, force: true })
  }
})

/* ── Issue #103（验收 2/4）：chat 六端点显式 AUTH_USER，会话级凭据返回 required_auth 且不发请求 ── */

test('Issue #103 chat API 六端点显式 AUTH_USER：tk_/tko_ 拒绝为 required_auth，不换身份重试', async () => {
  const env = {
    GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth-chat.json',
    GRAPE_API_TOKEN: undefined,
    GRAPE_SESSION_TOKEN: 'tk_chat_only',
    GRAPE_BASE_URL: 'https://chat.example',
  }
  const orig = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const invocations = [
      ['listChatConversations', [{ env }]],
      ['ensureIssueChat', ['o', 'r', 1, { env }]],
      ['getChatMessages', ['c1', '', { env }]],
      ['submitChatMessage', [{ message: 'hi' }, { env }]],
      ['chatTaskStatus', ['t1', { env }]],
      ['recallChatMessage', ['m1', { env }]],
    ]
    for (const [fn, args] of invocations) {
      await assert.rejects(
        api[fn](...args),
        (e) => e instanceof GrapeApiError && e.code === 'required_auth' && /用户级凭据/.test(e.hint || ''),
        `${fn} 必须显式 AUTH_USER，tk_ 不得当作用户凭据`,
      )
    }
    assert.equal(calls, 0, 'tk_ 不得发起请求或换身份重试')
  } finally {
    globalThis.fetch = orig
  }
})

/* ── Issue #105：错误 detail 先脱敏后截断，token 片段不回显 ── */

test('#105 apiRequest 错误 detail 脱敏：tk_/grape_/Bearer 片段不回显且仍截断 300 字', async () => {
  const origFetch = globalThis.fetch
  const token = 'tk_api_secret_abcdef123456'
  const bearer = 'Bearer apiBearer.secret.value'
  globalThis.fetch = async () => new Response(JSON.stringify({
    message: `upstream rejected ${token} ${bearer} ${'z'.repeat(500)}`,
  }), { status: 400, headers: { 'content-type': 'application/json' } })
  try {
    await assert.rejects(
      apiRequest('GET', '/api/x', {
        env: {
          GRAPE_AUTH_FILE: '/nonexistent/x.json',
          GRAPE_API_TOKEN: 'grape_fake_for_api',
          GRAPE_BASE_URL: 'https://grape.test',
        },
      }),
      (e) => {
        assert.equal(e.status, 400)
        assert.ok(e.message.includes('*******'), e.message)
        assert.ok(!e.message.includes(token), e.message)
        assert.ok(!e.message.includes('apiBearer.secret'), e.message)
        assert.ok(!e.message.includes(token.slice(0, 8)), e.message)
        assert.ok(e.message.length <= 330, `detail 仍应截断：${e.message.length}`)
        return true
      },
    )
  } finally {
    globalThis.fetch = origFetch
  }
})

test('#105 apiUpload 校验 detailErrors 与 message 同步脱敏，工具指引保留', async () => {
  const origFetch = globalThis.fetch
  const secret = 'tk_upload_secret_123456'
  globalThis.fetch = async () => new Response(JSON.stringify({
    detail: {
      message: `上传失败 ${secret}`,
      errors: [`字段错误 ${secret}`, '请用 grape_upload_skill 重新上传'],
    },
  }), { status: 422, headers: { 'content-type': 'application/json' } })
  try {
    await assert.rejects(
      apiUpload('/api/skills/upload', new FormData(), {
        env: {
          GRAPE_AUTH_FILE: '/nonexistent/x.json',
          GRAPE_API_TOKEN: 'grape_fake_for_api',
          GRAPE_BASE_URL: 'https://grape.test',
        },
      }),
      (e) => {
        assert.equal(e.status, 422)
        assert.ok(!e.message.includes(secret), e.message)
        assert.ok(e.message.includes('*******'), e.message)
        assert.equal(e.detailErrors.length, 2)
        assert.ok(!e.detailErrors[0].includes(secret), e.detailErrors[0])
        assert.ok(e.detailErrors[0].includes('*******'), e.detailErrors[0])
        assert.equal(e.detailErrors[1], '请用 grape_upload_skill 重新上传', '工具名指引不得被抹除')
        return true
      },
    )
  } finally {
    globalThis.fetch = origFetch
  }
})
