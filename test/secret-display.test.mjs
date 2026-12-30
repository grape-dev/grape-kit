import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { MASKED_TOKEN, maskSecret, fallbackJson, renderTakeoverDoctor } from '../src/render.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

test('#105 render 单源掩码：MASKED_TOKEN / maskSecret 多长度与空前缀统一 *******', () => {
  assert.equal(MASKED_TOKEN, '*******')
  assert.equal(maskSecret(''), '')
  assert.equal(maskSecret(null), '')
  assert.equal(maskSecret(undefined), '')
  for (const tok of ['a', 'tk_1', 'tko_short', 'grape_mid_123', `grape_${'a'.repeat(64)}`, 'Bearer-like-secret']) {
    assert.equal(maskSecret(tok), MASKED_TOKEN, `非空 token 应统一为 *******：${tok}`)
  }
  assert.ok(!read('src/render.mjs').includes('slice(0, 2)****'), '不得保留首尾前缀掩码')
  assert.ok(!read('src/takeover-doctor.mjs').includes('maskToken'), 'doctor 不得再自带 maskToken 两套实现')
})

test('#105 fallbackJson 递归脱敏：键名大小写不敏感、字符串前缀/Bearer、base_url 明文、循环引用、先脱敏后截断', () => {
  const secrets = [
    'tko_session_secret_123456',
    'tk_worker_secret_abcdef',
    'grape_user_key_secret_987',
    'Bearer super.secret.jwt.value',
    'plain-password-value',
    'cookie-secret',
  ]
  const data = {
    base_url: 'https://grape.example.test',
    GRAPE_SESSION_TOKEN: secrets[0],
    Token: secrets[0],
    nested: {
      api_key: secrets[2],
      authorization: secrets[3],
      password: secrets[4],
      Cookie: secrets[5],
      note: `failed ${secrets[1]} / ${secrets[2]} / ${secrets[3]}`,
    },
    visible: 'keep-me',
  }
  const out = fallbackJson(data)
  assert.ok(out.includes('https://grape.example.test'), 'base_url 仍应明文')
  assert.ok(out.includes('keep-me'))
  assert.ok(out.includes('*******'))
  for (const s of secrets) assert.ok(!out.includes(s), `不得含明文 ${s}`)
  assert.ok(!out.includes('super.secret'), 'Bearer 后值不得残留')

  const cyc = { visible: 'root', token: 'grape_cycle_secret_12345' }
  cyc.self = cyc
  const cycOut = fallbackJson(cyc)
  assert.ok(cycOut.includes('root'))
  assert.ok(!cycOut.includes('grape_cycle_secret_12345'), '循环引用也必须脱敏')
  assert.ok(cycOut.includes('*******'))

  const huge = { token: 'grape_huge_secret_999', blob: 'x'.repeat(9000) }
  const hugeOut = fallbackJson(huge)
  assert.ok(hugeOut.length <= 8100, `超长对象应截断到 8000 字内（实际 ${hugeOut.length}）`)
  assert.ok(!hugeOut.includes('grape_huge_secret_999'))
  assert.ok(hugeOut.includes('*******'), '超长对象先脱敏后截断')
})

test('#105 renderTakeoverDoctor 只呈现固定 *******（无 token 本体/前缀）', async () => {
  const { runTakeoverDoctor } = await import('../src/takeover-doctor.mjs')
  const tok = 'tko_doctor_secret_abcdef'
  const res = runTakeoverDoctor({
    cwd: process.cwd(),
    env: { GRAPE_SESSION_TOKEN: tok, GRAPE_AUTH_FILE: '/nonexistent/x.json' },
    platform: 'linux',
    runGit: () => ({ status: 0, stdout: 'git version 2.0', stderr: '', error: '' }),
  })
  const detail = res.checks.find((c) => c.id === 'session-credential').detail
  assert.ok(detail.includes('*******'), `应呈现固定掩码：${detail}`)
  assert.ok(!detail.includes(tok))
  assert.ok(!detail.includes(`${tok.slice(0, 2)}****`), '不得再出现首尾 2 位+星')
  assert.ok(!detail.includes(tok.slice(0, 6)), '不得回显前缀')
  const md = renderTakeoverDoctor(res)
  assert.ok(!md.includes(tok) && !md.includes(tok.slice(0, 6)))
})

test('#105 _lib post 输出脱敏且保留长度上限', async () => {
  const { createServer } = await import('node:http')
  const { post } = await import('../skills/grape-remote/scripts/takeover/_lib.mjs')
  const leaked = 'tko_response_secret_123456'
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      ok: true,
      GRAPE_SESSION_TOKEN: leaked,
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
  assert.match(out, /LABEL 200/)
  assert.ok(out.includes('*******'))
  for (const s of [leaked, 'tk_other_secret_9', 'abc.def']) assert.ok(!out.includes(s), `输出不得含 ${s}`)
  assert.ok(out.length < 2500, '仍应截断到 2000 字附近')
})