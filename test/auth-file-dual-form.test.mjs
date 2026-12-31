/**
 * Issue #106 · GRAPE_AUTH_FILE 双形态兼容 + CLI 回退注入 baseUrl/token
 *
 * seam（公开接口）：
 *   - `src/api.mjs` 的 `readAuthChannel` / `resolveCredentials` / `getBaseUrl` / `resolveSessionCredentials`
 *   - `src/takeover-doctor.mjs` 的 `parseAuthFileText` / `runTakeoverDoctor`
 *   - `src/cli.mjs` 的 `runGrape`（子进程 env 合并与失败提示）
 *   - `skills/grape-remote/scripts/takeover/_lib.mjs` 的 `resolveCreds` / `resolveUserToken`
 *
 * 覆盖：JSON / 单行纯文本 / 多行非 JSON / 坏文件四态、BOM、doctor 同口径、
 *      spawn env 注入（baseUrl 归一化、按身份 user/session、不把 JSON 文件路径原样交给 CLI）、
 *      失败提示含 baseUrl 与来源且不含 token、文档口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  getBaseUrl, readAuthChannel, resolveCredentials, resolveSessionCredentials, resolveUserCredentials,
} from '../src/api.mjs'
import { parseAuthFileText, runTakeoverDoctor } from '../src/takeover-doctor.mjs'
import { runGrape } from '../src/cli.mjs'
import { resolveCreds, resolveUserToken } from '../skills/grape-remote/scripts/takeover/_lib.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const tmp = () => mkdtempSync(join(tmpdir(), 'grape-auth-dual-'))

const writePlain = (dir, name, text) => {
  const p = join(dir, name)
  writeFileSync(p, text)
  return p
}

const gitOk = (args) => (args[0] === '--version'
  ? { status: 0, stdout: 'git version 2.43.0', stderr: '', error: '' }
  : { status: 1, stdout: '', stderr: '', error: '' })
const checkOf = (res, id) => res.checks.find((c) => c.id === id)

/* ── readAuthChannel 四态 ────────────────────────────── */

test('#106 readAuthChannel 双形态：JSON / 单行纯文本（BOM+换行）/ 多行非 JSON / 坏 JSON / 空文件', () => {
  const dir = tmp()
  try {
    const json = writePlain(dir, 'json.json', '\uFEFF' + JSON.stringify({ token: 'grape_json_1', base_url: 'https://j.example' }))
    const j = readAuthChannel({ GRAPE_AUTH_FILE: json })
    assert.equal(j.parseError, false)
    assert.equal(j.cfg.token, 'grape_json_1')
    assert.equal(j.cfg.base_url, 'https://j.example')

    const plain = writePlain(dir, 'plain.txt', '\uFEFFtko_plainTextToken123\r\n')
    const t = readAuthChannel({ GRAPE_AUTH_FILE: plain })
    assert.equal(t.exists, true)
    assert.equal(t.parseError, false, '单行纯 token 是新增兼容形态，不得判解析失败')
    assert.equal(t.cfg.token, 'tko_plainTextToken123', '去 BOM、trim 后整行即 token')

    const multiline = writePlain(dir, 'multi.txt', 'first_line_not_json\nsecond line\n')
    const m = readAuthChannel({ GRAPE_AUTH_FILE: multiline })
    assert.equal(m.parseError, true, '多行非 JSON fail-closed')
    assert.equal(m.cfg, null)
    assert.deepEqual(Object.keys(m).sort(), ['authFile', 'cfg', 'exists', 'parseError'], '错误对象不携带原文/消息')

    const brokenJson = writePlain(dir, 'broken.json', '{"token":"grape_leak_me"')
    const b = readAuthChannel({ GRAPE_AUTH_FILE: brokenJson })
    assert.equal(b.parseError, true)
    assert.equal(b.cfg, null)
    assert.ok(!JSON.stringify(b).includes('grape_leak_me'), '解析失败不得回显文件内容')

    const empty = writePlain(dir, 'empty.txt', '  \n')
    const e = readAuthChannel({ GRAPE_AUTH_FILE: empty })
    assert.equal(e.parseError, true, '空文件 fail-closed')
    assert.equal(e.cfg, null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#106 纯文本文件通道被 resolveCredentials / getBaseUrl 命中（优先级不变）', () => {
  const dir = tmp()
  try {
    const plain = writePlain(dir, 'auth.txt', 'grape_plainKey_123\n')
    const cred = resolveCredentials({ GRAPE_AUTH_FILE: plain })
    assert.equal(cred.token, 'grape_plainKey_123')
    assert.equal(cred.sourceKind, 'file')
    assert.equal(cred.baseUrl, 'https://www.grapedev.cn/', '纯文本无 base_url 时回落默认实例（#104 起默认值带尾斜杠）')

    const json = writePlain(dir, 'auth.json', JSON.stringify({ token: 'grape_jsonKey_123', base_url: 'https://file.example' }))
    assert.equal(getBaseUrl({ GRAPE_AUTH_FILE: json }), 'https://file.example')
    // 优先级不变：env 仍覆盖文件通道
    assert.equal(resolveCredentials({ GRAPE_AUTH_FILE: json, GRAPE_API_TOKEN: 'grape_envKey_1' }).sourceKind, 'env')
    // 会话级身份仍只认 tko_/tk_
    assert.equal(resolveSessionCredentials({ GRAPE_AUTH_FILE: writePlain(dir, 'sess.txt', 'tko_sessionKey_9') }).token, 'tko_sessionKey_9')
    assert.equal(resolveUserCredentials({ GRAPE_AUTH_FILE: writePlain(dir, 'sess2.txt', 'tko_sessionKey_9') }).token, '')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── doctor / parseAuthFileText 同口径 ───────────────── */

test('#106 parseAuthFileText 接受单行纯文本，多行非 JSON fail-closed 不回显', () => {
  const text = parseAuthFileText('\uFEFFtko_plainTextToken999\n')
  assert.equal(text.form, 'text')
  assert.equal(text.token, 'tko_plainTextToken999', '纯文本是运行时支持的形态，应给出可用 token')
  assert.equal(text.error, '')

  const multi = parseAuthFileText('line_one_secret\nline_two_secret\n')
  assert.equal(multi.token, '')
  assert.ok(multi.error, '多行非 JSON 必须报错')
  assert.ok(!JSON.stringify(multi).includes('line_one_secret'), '错误信息不得回显内容')

  assert.equal(parseAuthFileText('   \n').token, '')
  assert.ok(parseAuthFileText('   \n').error)
})

test('#106 doctor：纯文本 GRAPE_AUTH_FILE → token-file ok + session-credential ok', () => {
  const cwd = tmp()
  try {
    const p = join(cwd, '.grape-takeover-token')
    writeFileSync(p, 'tko_plainTextToken999\n', { mode: 0o600 })
    try { chmodSync(p, 0o600) } catch { /* win32 */ }
    const res = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk })
    const tf = checkOf(res, 'token-file')
    assert.equal(tf.status, 'ok', '纯文本文件与运行时同口径可用，不得判 fail')
    assert.doesNotMatch(tf.detail, /tko_plainTextToken999/, '不得回显明文')
    const sc = checkOf(res, 'session-credential')
    assert.equal(sc.status, 'ok')
    assert.notEqual(res.verdict, 'fail')
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

/* ── 随包接管脚本 _lib.mjs 同口径 ───────────────────── */

test('#106 _lib.mjs resolveCreds 读纯文本与 JSON 两种形态（用户/会话分身份）', () => {
  const dir = tmp()
  const saved = { ...process.env }
  try {
    const plain = writePlain(dir, 'auth.txt', 'tko_libPlainToken_16\n')
    process.env = { GRAPE_AUTH_FILE: plain, GRAPE_SESSION_TOKEN: '', GRAPE_API_TOKEN: '' }
    const sess = resolveCreds()
    assert.equal(sess.token, 'tko_libPlainToken_16')
    assert.match(sess.source, /file:/)

    const plainUser = writePlain(dir, 'auth2.txt', 'grape_libUserToken_16\n')
    process.env = { GRAPE_AUTH_FILE: plainUser, GRAPE_SESSION_TOKEN: '', GRAPE_API_TOKEN: '' }
    const user = resolveUserToken()
    assert.equal(user.token, 'grape_libUserToken_16')

    const json = writePlain(dir, 'auth.json', JSON.stringify({ token: 'tko_libJsonToken_16', base_url: 'https://lib.example' }))
    process.env = { GRAPE_AUTH_FILE: json, GRAPE_SESSION_TOKEN: '', GRAPE_API_TOKEN: '' }
    assert.equal(resolveCreds().token, 'tko_libJsonToken_16')
    assert.equal(resolveCreds().base, 'https://lib.example')
  } finally {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ── runGrape env 注入 ───────────────────────────────── */

const fakeBin = (dir, { fail = false } = {}) => {
  const script = join(dir, 'dump-env.mjs')
  writeFileSync(script, fail
    ? "process.stderr.write('simulated cli error\\n'); process.exit(1)\n"
    : `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), env: {
        base: process.env.GRAPE_BASE_URL ?? null,
        api: process.env.GRAPE_API_TOKEN ?? null,
        session: process.env.GRAPE_SESSION_TOKEN ?? null,
        authFile: process.env.GRAPE_AUTH_FILE ?? null,
        mode: process.env.GRAPE_CLI_MODE ?? null,
      } }) + '\\n')\n`)
  const wrapper = join(dir, 'fake-grape')
  writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(wrapper, 0o755)
  return wrapper
}

test('#106 runGrape 注入 JSON 文件通道的 baseUrl + 用户级 token，不把 JSON 文件路径交给 CLI', async () => {
  const dir = tmp()
  try {
    const auth = writePlain(dir, 'auth.json', JSON.stringify({ token: 'grape_fileKey_123', base_url: 'https://file.example/' }))
    const bin = fakeBin(dir)
    const { json } = await runGrape(['issues', 'list'], {
      bin,
      env: { GRAPE_AUTH_FILE: auth, GRAPE_API_TOKEN: '', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: '' },
    })
    assert.equal(json.env.base, 'https://file.example', '注入归一化 baseUrl（去尾斜杠）')
    assert.equal(json.env.api, 'grape_fileKey_123')
    assert.equal(json.env.session, null)
    assert.equal(json.env.authFile, null, '不把 JSON 文件路径原样交给只认纯文本的 CLI')
    assert.equal(json.env.mode, 'USER', '保留 GRAPE_CLI_MODE=USER')
    assert.ok(!json.argv.some((a) => String(a).includes('grape_fileKey_123')), 'token 不得进 argv')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#106 runGrape 纯文本文件 / 会话级身份注入 GRAPE_SESSION_TOKEN，baseUrl 缺省归一化', async () => {
  const dir = tmp()
  try {
    const bin = fakeBin(dir)
    const plain = writePlain(dir, 'plain.txt', 'grape_plainKey_456\n')
    const u = await runGrape(['issues', 'list'], {
      bin,
      env: { GRAPE_AUTH_FILE: plain, GRAPE_API_TOKEN: '', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: '' },
    })
    assert.equal(u.json.env.api, 'grape_plainKey_456')
    assert.equal(u.json.env.base, 'https://www.grapedev.cn', '无 base_url 时注入默认实例，不是 CLI 的 localhost:8000')

    const sess = writePlain(dir, 'sess.json', JSON.stringify({ token: 'tko_sessionKey_789', base_url: 'https://sess.example' }))
    const s = await runGrape(['takeover', 'status'], {
      bin,
      env: { GRAPE_AUTH_FILE: sess, GRAPE_API_TOKEN: '', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: '' },
    })
    assert.equal(s.json.env.session, 'tko_sessionKey_789', '会话级身份注入 GRAPE_SESSION_TOKEN')
    assert.equal(s.json.env.api, null)
    assert.equal(s.json.env.base, 'https://sess.example')

    const explicit = await runGrape(['issues', 'list'], {
      bin,
      env: { GRAPE_API_TOKEN: 'grape_envKey_999', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: 'https://env.example/' },
    })
    assert.equal(explicit.json.env.base, 'https://env.example', '既有 GRAPE_BASE_URL 归一化保留')
    assert.equal(explicit.json.env.api, 'grape_envKey_999')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#106 runGrape 失败提示含实际 baseUrl 与来源、不含 token；坏文件 fail-closed', async () => {
  const dir = tmp()
  try {
    const bin = fakeBin(dir, { fail: true })
    const auth = writePlain(dir, 'auth.json', JSON.stringify({ token: 'grape_secret_should_not_echo', base_url: 'https://file.example' }))
    await assert.rejects(
      runGrape(['issues', 'list'], { bin, env: { GRAPE_AUTH_FILE: auth, GRAPE_API_TOKEN: '', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: '' } }),
      (err) => {
        assert.match(err.message, /https:\/\/file\.example/, '提示应含实际目标 baseUrl')
        assert.match(err.message, /来源/, '提示应含来源说明')
        assert.match(err.message, /file:/, '来源应指出文件通道')
        assert.ok(!err.message.includes('grape_secret_should_not_echo'), '错误提示不得回显 token')
        assert.ok(!err.message.includes('localhost:8000'), '不得出现 CLI 默认 localhost:8000')
        return true
      },
    )

    const broken = writePlain(dir, 'broken.txt', 'lineA_secret\nlineB_secret\n')
    await assert.rejects(
      runGrape(['issues', 'list'], { bin, env: { GRAPE_AUTH_FILE: broken, GRAPE_API_TOKEN: '', GRAPE_SESSION_TOKEN: '', GRAPE_BASE_URL: '' } }),
      (err) => {
        assert.ok(!err.message.includes('lineA_secret'), '坏文件不得回显内容')
        assert.match(err.message, /https:\/\/www\.grapedev\.cn/, '坏文件按默认实例提示，不落到 localhost:8000')
        return true
      },
    )
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── 文档口径 ────────────────────────────────────────── */

test('#106 文档同步：README 双语与 SKILL 讲清 GRAPE_AUTH_FILE 双形态与 CLI env 注入', () => {
  const en = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(en, /plain[- ]?text/i, '英文 README 应说明纯文本兼容形态')
  const zh = readFileSync(join(ROOT, 'README.zh.md'), 'utf8')
  assert.match(zh, /纯文本/, '中文 README 应说明纯文本兼容形态')
  const skill = readFileSync(join(ROOT, 'skills/grape-remote/SKILL.md'), 'utf8')
  assert.match(skill, /纯文本/, '随包 SKILL 应说明纯文本兼容形态')
  assert.match(skill, /GRAPE_SESSION_TOKEN/, '随包 SKILL 应说明 CLI 回退按身份注入会话凭据')
  const arch = readFileSync(join(ROOT, 'docs/20261114-takeover-architecture.md'), 'utf8')
  const tokenFileLine = arch.split('\n').find((l) => l.includes('`token-file`')) || ''
  assert.match(tokenFileLine, /单行纯/, '架构文档 token-file 口径应写明单行纯文本受支持')
  assert.doesNotMatch(tokenFileLine, /运行时不支持/, '架构文档 token-file 不得再写纯文本运行时不支持')
})
