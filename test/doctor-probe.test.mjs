import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* Issue #46：doctor --probe 的 token 有效性探针。
 * Seam = CLI 公开入口 `doctor [--target <宿主>] --probe`；断言用户可见输出与「是否真的发了鉴权请求」，
 * 不测内部 helper。本地 http stub 参考 test/api.test.mjs 的 serveHealth 模式：
 * 200 / 401 / 网络错误 / 无 token 零请求 / 不带 --probe 零请求 / file 档 401。 */

const SETUP = new URL('../grape-kit.mjs', import.meta.url).pathname
const AUTH_LABEL = '凭据有效性（GET /api/auth/me）'

const homes = []
function home() {
  const h = mkdtempSync(join(tmpdir(), 'grape-kit-probe-'))
  homes.push(h)
  return h
}
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true })
})

/** 隔离 HOME / 凭据通道：GRAPE_HOME 与 GRAPE_AUTH_FILE 显式指向临时目录（win32 上 HOME 不影响 homedir()）。
 *  ⚠️ 必须异步起子进程：本地 stub server 与用例同进程，spawnSync 会阻塞事件循环 → stub 永不回包（探针假超时）。 */
function run(args, h, extraEnv = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SETUP, ...args], {
      cwd: h,
      env: {
        ...process.env,
        HOME: h,
        GRAPE_HOME: join(h, '.grape'),
        GRAPE_AUTH_FILE: join(h, 'auth.json'),
        GRAPE_API_TOKEN: '',
        GRAPE_API_TOKEN_ONCE: '',
        GRAPE_CODEARTS_CONFIG: '',
        GRAPE_OFFICEACE_MANIFEST: '',
        GRAPE_CODEX_CONFIG: '',
        GRAPE_OPENCLAW_CONFIG: '',
        GRAPE_HERMES_CONFIG: '',
        GRAPE_TRAE_CONFIG: '',
        HERMES_HOME: '',
        ATOMCODE_HOME: '',
        DSH_HOME: '',
        ...extraEnv,
      },
    })
    let stdout = ''
    let stderr = ''
    p.stdout.setEncoding('utf8')
    p.stderr.setEncoding('utf8')
    p.stdout.on('data', (d) => { stdout += d })
    p.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => p.kill('SIGKILL'), 60_000)
    p.on('close', (code) => {
      clearTimeout(timer)
      resolve({ status: code, stdout, stderr })
    })
  })
}

/** 本地 stub：记录收到的请求路径（断言「有没有真发鉴权请求」），按 handler 回包 */
function serveStub(handler) {
  return new Promise((resolve) => {
    const paths = []
    const srv = createHttpServer((req, res) => {
      paths.push(String(req.url))
      handler(req, res)
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, paths }))
  })
}

/** 拿一个确定关闭的端口：监听后立即释放 → 连接必然 ECONNREFUSED */
function closedPort() {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

const jsonReply = (status, body) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** 无 token 明文：stdout/stderr 都不得出现 */
function assertNoToken(r, token) {
  assert.ok(!String(r.stdout).includes(token), `stdout 不得回显 token：${r.stdout}`)
  assert.ok(!String(r.stderr).includes(token), `stderr 不得回显 token：${r.stderr}`)
}

test('doctor --probe：有效 token（200）新增 [ok] 行并显示用户名与 env 档位，不回显 token', async () => {
  const TOKEN = 'grape_fake_probe_ok_0001'
  const h = home()
  const { srv, port, paths } = await serveStub((req, res) => {
    if (String(req.url) === '/api/auth/me') return jsonReply(200, { user: { name: 'alice' } })(req, res)
    return jsonReply(200, {})(req, res)
  })
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
      GRAPE_API_TOKEN: TOKEN,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(
      r.stdout,
      /\[ok\] 凭据有效性（GET \/api\/auth\/me）: ok（token 有效，用户：alice；当前档位 ② env GRAPE_API_TOKEN/,
    )
    assert.ok(paths.includes('/api/auth/me'), `应真发鉴权请求，实际=${paths.join(',')}`)
    assertNoToken(r, TOKEN)
  } finally { srv.close() }
})

test('医生汇总模式（裸 doctor --probe）同样带探针且退出码 0（doctorAll await 生效）', async () => {
  const TOKEN = 'grape_fake_probe_bare_0002'
  const h = home()
  const { srv, port } = await serveStub((req, res) => {
    if (String(req.url) === '/api/auth/me') return jsonReply(200, { username: 'bob' })(req, res)
    return jsonReply(200, {})(req, res)
  })
  try {
    const r = await run(['doctor', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
      GRAPE_API_TOKEN: TOKEN,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[ok\] 凭据有效性（GET \/api\/auth\/me）: ok（token 有效，用户：bob；/)
    assertNoToken(r, TOKEN)
  } finally { srv.close() }
})

test('doctor --probe：失效 token（401）→ [!!] 含 401 / 恢复指引 / env 档位 / 清理 env 提示', async () => {
  const TOKEN = 'grape_fake_probe_revoked_0003'
  const h = home()
  const { srv, port } = await serveStub((req, res) => {
    if (String(req.url) === '/api/auth/me') return jsonReply(401, { detail: 'Invalid or revoked API Key' })(req, res)
    return jsonReply(200, {})(req, res)
  })
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
      GRAPE_API_TOKEN: TOKEN,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[!!\] 凭据有效性（GET \/api\/auth\/me）: 401 鉴权失败：token 无效或过期：/)
    assert.match(r.stdout, /app\/#account\/profile/, '401 必须带恢复指引（生成/重置 API Key 地址）')
    assert.match(r.stdout, /当前生效档位 ② env GRAPE_API_TOKEN/)
    assert.match(r.stdout, /覆盖 file/, 'env 档命中时提示 env 覆盖了 file 档')
    assert.match(r.stdout, /优先清理 GRAPE_API_TOKEN/)
    assertNoToken(r, TOKEN)
  } finally { srv.close() }
})

test('doctor --probe：网络不可达 → [--] note（非凭据结论），与 401 的 [!!] 明确区分', async () => {
  const h = home()
  const port = await closedPort()
  const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
    GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
    GRAPE_API_TOKEN: 'grape_fake_probe_net_0004',
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] 凭据有效性（GET \/api\/auth\/me）: note（未完成：网络不可达\/超时，非凭据结论/)
  assert.doesNotMatch(r.stdout, /\[!!\] 凭据有效性/)
})

test('doctor --probe：无 token → 维持「未设置（需配置凭据）」，无探针行，鉴权请求数 0', async () => {
  const h = home()
  const { srv, port, paths } = await serveStub((req, res) => jsonReply(200, {})(req, res))
  try {
    const r = await run(['doctor', '--probe'], h, { GRAPE_BASE_URL: `http://127.0.0.1:${port}` })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /未设置（需配置凭据）/, '无 token 时既有 Missing token 文案必须保留')
    assert.doesNotMatch(r.stdout, /凭据有效性/, '无 token 不应新增探针行')
    assert.equal(paths.filter((p) => p === '/api/auth/me').length, 0, `不得发鉴权请求，实际=${paths.join(',')}`)
  } finally { srv.close() }
})

test('doctor（不带 --probe）：零网络行为不变，stub 收不到任何请求', async () => {
  const h = home()
  const { srv, port, paths } = await serveStub((req, res) => jsonReply(200, {})(req, res))
  try {
    const r = await run(['doctor', '--target', 'codex'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
      GRAPE_API_TOKEN: 'grape_fake_probe_noprobe_0005',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stdout, /凭据有效性/)
    assert.equal(paths.length, 0, `不带 --probe 不得发起任何请求，实际=${paths.join(',')}`)
  } finally { srv.close() }
})

test('doctor --probe：file 档失效 token（401）→ 档位标为 ③ file <authFile>', async () => {
  const TOKEN = 'grape_fake_probe_file_0006'
  const h = home()
  const { srv, port } = await serveStub((req, res) => {
    if (String(req.url) === '/api/auth/me') return jsonReply(401, { detail: 'Invalid or revoked API Key' })(req, res)
    return jsonReply(200, {})(req, res)
  })
  const authFile = join(h, 'auth.json')
  writeFileSync(authFile, JSON.stringify({ token: TOKEN, base_url: `http://127.0.0.1:${port}` }))
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, { GRAPE_AUTH_FILE: authFile })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[!!\] 凭据有效性（GET \/api\/auth\/me）: 401 鉴权失败：/)
    const probeLine = r.stdout.split('\n').find((l) => l.includes('凭据有效性')) || ''
    assert.ok(probeLine.includes('当前生效档位 ③ file '), `file 档应标出档位与 authFile：${probeLine}`)
    assert.ok(probeLine.includes(authFile), `file 档应标出 authFile 路径：${probeLine}`)
    assert.ok(!probeLine.includes('② env'), `file 档不得误标 env 档（env 已清空）：${probeLine}`)
    assert.ok(!probeLine.includes('覆盖 file'), `file 档不追加 env 覆盖提示：${probeLine}`)
    assertNoToken(r, TOKEN)
  } finally { srv.close() }
})

test('doctor --probe：服务端 5xx → [--] note（非凭据结论），不误报为凭据失败', async () => {
  const h = home()
  const { srv, port } = await serveStub((req, res) => {
    if (String(req.url) === '/api/auth/me') return jsonReply(503, { detail: 'maintenance' })(req, res)
    return jsonReply(200, {})(req, res)
  })
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
      GRAPE_API_TOKEN: 'grape_fake_probe_5xx_0007',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[--\] 凭据有效性（GET \/api\/auth\/me）: note（未完成：服务端 503，非凭据结论）/)
    assert.doesNotMatch(r.stdout, /\[!!\] 凭据有效性/)
  } finally { srv.close() }
})

/* Issue #52：契约连通性的返回值必须遵循 printChecks 的三态前缀约定（ok / note / 其它=失败），
 * 否则成功（contract 200）会被渲染成 [!!]，破坏「没有 [!!] 即就绪」的 doctor 退出约定。
 * Seam 与 #46 同一条：CLI 公开入口 `doctor --probe` 的用户可见输出，不测内部 helper。 */

test('Issue #52 doctor --probe：契约连通性可达（contract 200）→ [ok] ok（contract 200），不再误标 [!!]', async () => {
  const h = home()
  // 回显服务对所有路径（含 /static/openapi.json）回 200 → 契约连通性可判定为成功
  const { srv, port } = await serveStub((req, res) => jsonReply(200, {})(req, res))
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[ok\] 契约连通性: ok（contract 200）/)
    assert.doesNotMatch(r.stdout, /\[!!\] 契约连通性/, '成功路径不得渲染为失败标记')
  } finally { srv.close() }
})

test('Issue #52 doctor --probe：契约连通性不可达 → [--] note（非失败结论），不误报 [!!]', async () => {
  const h = home()
  const port = await closedPort()
  const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
    GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] 契约连通性: note（网络不可达\/超时，非凭据结论/)
  assert.doesNotMatch(r.stdout, /\[!!\] 契约连通性/)
})

test('Issue #52 doctor --probe：契约连通性其它状态码（503）→ 仍 [!!] contract 503（契约端点真故障需修复）', async () => {
  const h = home()
  // 仅 /static/openapi.json 回 503，其余路径照常 200：可判定「端点可达但非 2xx」这一分支
  const { srv, port } = await serveStub((req, res) => {
    if (String(req.url) === '/static/openapi.json') return jsonReply(503, { detail: 'maintenance' })(req, res)
    return jsonReply(200, {})(req, res)
  })
  try {
    const r = await run(['doctor', '--target', 'codex', '--probe'], h, {
      GRAPE_BASE_URL: `http://127.0.0.1:${port}`,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[!!\] 契约连通性: contract 503/, '非 2xx 必须是失败态（原样保留状态码）')
    assert.doesNotMatch(r.stdout, /\[ok\] 契约连通性/, '非 2xx 不得误标为通过')
    assert.doesNotMatch(r.stdout, /\[--\] 契约连通性/, '非 2xx 不得误判为网络不可达的 note')
  } finally { srv.close() }
})
