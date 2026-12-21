/**
 * Issue #84 · 接管前自检（doctor --takeover / grape_takeover_doctor）
 *
 * seam（公开接口）：
 *   - `src/takeover-doctor.mjs` 的 `runTakeoverDoctor` / `parseAuthFileText` / `resolveTakeoverTokenPath`
 *     （纯检查，依赖全部可注入：env / platform / cwd / runGit / writeProbe）；
 *   - `src/render.mjs` 的 `renderTakeoverDoctor` / `renderRequiredAuth`（回执翻译）/ `materializeRepair`；
 *   - `src/skill-materialize.mjs` 的失败原因码 `failureReasonCode` 与 `reason_code` 字段。
 *
 * 覆盖：六类检查各自 pass/warn/fail/unknown 三态、只读无副作用、修复命令可复制、
 *      required_auth 现象→原因→修复翻译、Windows（C:\ / MSYS）token 路径解析、理由码映射。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  TAKEOVER_CHECK_IDS, parseAuthFileText, resolveTakeoverTokenPath, runTakeoverDoctor,
} from '../src/takeover-doctor.mjs'
import { materializeRepair, renderRequiredAuth, renderTakeoverDoctor } from '../src/render.mjs'
import { failureReasonCode, materializeTakeoverToken } from '../src/skill-materialize.mjs'
import { GitIgnoreError } from '../src/git-ignore.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'grape-tdo-'))
const drop = (p) => rmSync(p, { recursive: true, force: true })
const POSIX = process.platform !== 'win32'
const checkOf = (res, id) => res.checks.find((c) => c.id === id)

const gitOk = (args) => (args[0] === '--version'
  ? { status: 0, stdout: 'git version 2.43.0', stderr: '', error: '' }
  : { status: 1, stdout: '', stderr: '', error: '' })
const gitMissing = () => ({ status: null, stdout: '', stderr: '', error: 'ENOENT' })
const gitGcm = (args) => {
  if (args[0] === '--version') return { status: 0, stdout: 'git version 2.43.0', stderr: '', error: '' }
  if (args[0] === 'config') return { status: 0, stdout: 'manager-core\n', stderr: '', error: '' }
  return { status: 1, stdout: '', stderr: '', error: '' }
}

const writeAuth = (dir, payload, mode = 0o600) => {
  const p = join(dir, '.grape-takeover-token')
  writeFileSync(p, payload, { mode })
  try { chmodSync(p, mode) } catch { /* win32 */ }
  return p
}

/* ── 六类检查：结构 + 三态 ─────────────────────────────── */

test('T1 六类检查齐备，每项返回 {id,status,detail,repair}，三态后汇总 verdict', () => {
  const cwd = tmp()
  try {
    writeAuth(cwd, JSON.stringify({ token: 'tko_abc123456789', base_url: 'https://www.grapedev.cn' }))
    const res = runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_abc123456789' }, platform: 'linux', runGit: gitOk })
    assert.deepEqual(res.checks.map((c) => c.id), TAKEOVER_CHECK_IDS)
    for (const c of res.checks) {
      assert.ok(['ok', 'warn', 'fail', 'unknown'].includes(c.status), `${c.id} 状态非法: ${c.status}`)
      assert.equal(typeof c.detail, 'string', `${c.id} 必须给 detail`)
      assert.equal(typeof c.repair, 'string', `${c.id} 必须给 repair（无问题可为空串）`)
    }
    assert.equal(res.summary.ok + res.summary.warn + res.summary.fail + res.summary.unknown, TAKEOVER_CHECK_IDS.length)
    assert.ok(['ok', 'warn', 'fail'].includes(res.verdict))
    assert.equal(res.verdict, res.summary.fail ? 'fail' : res.summary.warn ? 'warn' : 'ok')
  } finally { drop(cwd) }
})

test('T2 git-on-path：ENOENT → fail + 可复制修复（安装 git / 加 PATH），credential-helper 降级 unknown', () => {
  const cwd = tmp()
  try {
    const res = runTakeoverDoctor({ cwd, env: {}, platform: 'linux', runGit: gitMissing })
    const git = checkOf(res, 'git-on-path')
    assert.equal(git.status, 'fail')
    assert.match(git.detail, /ENOENT|未找到|不可用/)
    assert.match(git.repair, /PATH|安装 git/)
    const helper = checkOf(res, 'credential-helper')
    assert.equal(helper.status, 'unknown', 'git 缺失时不得瞎猜 credential helper')
    assert.match(helper.repair, /git-on-path|git/)
  } finally { drop(cwd) }
})

test('T3 credential-helper：GCM（manager-core）→ warn + `git config --local credential.helper ""` 修复', () => {
  const cwd = tmp()
  try {
    const res = runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a' }, platform: 'win32', runGit: gitGcm })
    const helper = checkOf(res, 'credential-helper')
    assert.equal(helper.status, 'warn')
    assert.match(helper.detail, /manager|GCM/i)
    assert.match(helper.repair, /credential\.helper/)
  } finally { drop(cwd) }
})

test('T4 token-file：`{token, base_url}` JSON 取 token 字段（不回显明文）；缺 token 字段/解析失败判 fail', () => {
  const cwd = tmp()
  try {
    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_fileSecret12345', base_url: 'https://x' }))
    const ok = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(ok.status, 'ok')
    assert.match(ok.detail, /JSON/)
    assert.ok(!ok.detail.includes('tko_fileSecret12345'), '不得回显 token 明文')

    writeAuth(cwd, JSON.stringify({ base_url: 'https://x' }))
    const missing = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(missing.status, 'fail')
    assert.match(missing.repair, /token|JSON/)

    writeAuth(cwd, '{not-json')
    const broken = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(broken.status, 'fail')
    assert.match(broken.repair, /JSON|token/)
  } finally { drop(cwd) }
})

test('T5 token-file：纯 token 文本兼容；无 token 文件 → warn（不误报 FAIL）', () => {
  const cwd = tmp()
  const empty = tmp()
  try {
    const p = writeAuth(cwd, 'tko_plainTextToken999\n')
    const text = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(text.status, 'ok')
    assert.match(text.detail, /文本/)

    const absent = checkOf(runTakeoverDoctor({ cwd: empty, env: {}, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(absent.status, 'warn')
    assert.match(absent.repair, /GRAPE_AUTH_FILE|takeover_start/)
  } finally { drop(cwd); drop(empty) }
})

test('T6 session-credential：env tko_ 命中（掩码）/ 文件通道命中 / 缺失 fail / 用户级 token 判 fail', () => {
  const cwd = tmp()
  const empty = tmp()
  try {
    const envHit = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_sessionToken123' }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(envHit.status, 'ok')
    assert.ok(!envHit.detail.includes('tko_sessionToken123'), '必须掩码')

    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_fromFile123456' }))
    const fileHit = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(fileHit.status, 'ok')
    assert.match(fileHit.detail, /文件|file|GRAPE_AUTH_FILE/)

    const absent = checkOf(runTakeoverDoctor({ cwd: empty, env: {}, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(absent.status, 'fail')
    assert.match(absent.repair, /takeover_start|GRAPE_SESSION_TOKEN/)

    const p2 = writeAuth(cwd, JSON.stringify({ token: 'grape_userKey123456' }))
    const wrong = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p2, GRAPE_API_TOKEN: 'grape_userKey123456' }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(wrong.status, 'fail')
    assert.match(wrong.repair, /tko_/)
  } finally { drop(cwd); drop(empty) }
})

test('T7 runtime-env：node<20 fail；工作区不可写 fail（可注入探针）；win32 无 MSYS warn', () => {
  const cwd = tmp()
  try {
    const oldNode = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a' }, platform: 'linux', runGit: gitOk, nodeVersion: '18.19.0' }), 'runtime-env')
    assert.equal(oldNode.status, 'fail')
    assert.match(oldNode.repair, /20/)

    const noWrite = checkOf(runTakeoverDoctor({
      cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a' }, platform: 'linux', runGit: gitOk,
      writeProbe: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) },
    }), 'runtime-env')
    assert.equal(noWrite.status, 'fail')
    assert.match(noWrite.repair, /可写|workspace/)

    const win = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a' }, platform: 'win32', runGit: gitOk }), 'runtime-env')
    assert.equal(win.status, 'warn')
    assert.match(win.repair, /Git Bash|MSYS|WSL/)
  } finally { drop(cwd) }
})

test('T8 token-perm：POSIX 0644 fail（chmod 600）；0600 ok；win32 warn（icacls）不判 FAIL；无文件 unknown', () => {
  if (!POSIX) return
  const cwd = tmp()
  try {
    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_permToken1234' }), 0o644)
    const loose = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-perm')
    assert.equal(loose.status, 'fail')
    assert.match(loose.repair, /chmod 600/)

    chmodSync(p, 0o600)
    const tight = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-perm')
    assert.equal(tight.status, 'ok')

    const win = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'win32', runGit: gitOk }), 'token-perm')
    assert.equal(win.status, 'warn')
    assert.match(win.repair, /icacls/)

    const empty = tmp()
    const none = checkOf(runTakeoverDoctor({ cwd: empty, env: {}, platform: 'linux', runGit: gitOk }), 'token-perm')
    assert.equal(none.status, 'unknown')
    drop(empty)
  } finally { drop(cwd) }
})

test('T9 只读无副作用：连跑两次结果一致，工作区文件/权限/内容零变化、不新建文件', () => {
  const cwd = tmp()
  try {
    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_readonly12345' }), 0o644)
    const before = { files: readdirSync(cwd).sort(), text: readFileSync(p, 'utf8'), mode: statSync(p).mode & 0o777 }
    const a = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk })
    const b = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk })
    assert.deepEqual(a.checks.map((c) => [c.id, c.status]), b.checks.map((c) => [c.id, c.status]), '检查必须幂等')
    assert.deepEqual(readdirSync(cwd).sort(), before.files, '不得新建/删除文件')
    assert.equal(readFileSync(p, 'utf8'), before.text, '不得改写 token 文件')
    assert.equal(statSync(p).mode & 0o777, before.mode, '不得改动权限位')
  } finally { drop(cwd) }
})

test('T10 Windows token 路径统一：C:\\ / MSYS /c/ 解析，GRAPE_AUTH_FILE 优先原样保留', () => {
  assert.equal(resolveTakeoverTokenPath({ workspace: 'C:\\ws', env: {} }).path, 'C:\\ws\\.grape-takeover-token')
  assert.equal(resolveTakeoverTokenPath({ workspace: 'C:\\ws\\', env: {} }).path, 'C:\\ws\\.grape-takeover-token')
  assert.equal(resolveTakeoverTokenPath({ workspace: '/c/ws', env: {} }).path, '/c/ws/.grape-takeover-token')
  const explicit = resolveTakeoverTokenPath({ workspace: '/c/ws', env: { GRAPE_AUTH_FILE: 'C:\\x\\auth.json' } })
  assert.equal(explicit.path, 'C:\\x\\auth.json')
  assert.equal(explicit.source, 'env:GRAPE_AUTH_FILE')
  assert.equal(resolveTakeoverTokenPath({ workspace: 'C:\\ws', env: { GRAPE_AUTH_FILE: '{{CWD}}\\.auth' } }).path, 'C:\\ws\\.auth')
})

test('T11 parseAuthFileText：BOM 剥离 / JSON 取 token+base_url / JSON 缺 token 报错 / 纯 token 文本 / 空', () => {
  const json = parseAuthFileText('\uFEFF{"token":"tko_a","base_url":"https://x"}')
  assert.equal(json.token, 'tko_a')
  assert.equal(json.baseUrl, 'https://x')
  assert.equal(json.form, 'json')

  const noToken = parseAuthFileText('{"base_url":"https://x"}')
  assert.equal(noToken.token, '')
  assert.match(noToken.error, /token/)

  const text = parseAuthFileText('tko_textToken\n')
  assert.equal(text.token, 'tko_textToken')
  assert.equal(text.form, 'text')

  assert.equal(parseAuthFileText('').token, '')
  assert.ok(parseAuthFileText('').error)
})

/* ── 回执翻译：required_auth / 物化原因码 ───────────────── */

test('T12 renderRequiredAuth 保持首行语义并追加「现象 → 原因 → 修复步骤」：会话级 / 用户级分列', () => {
  const session = renderRequiredAuth({
    required_auth: {
      code: 'required_auth', endpoint: 'progress',
      message: 'required_auth: /api/takeover/sessions/x/progress 需要会话级接管凭据 tko_（env.GRAPE_SESSION_TOKEN），当前身份不满足；不会静默改用另一身份重试',
      hint: '请在接管会话内调用',
    },
  })
  assert.match(session, /⚠️ required_auth/)
  assert.match(session, /现象 → 原因 → 修复步骤/)
  assert.match(session, /会话级|tko_/)
  assert.match(session, /grape_takeover_doctor|takeover_start/)

  const user = renderRequiredAuth({
    required_auth: {
      code: 'required_auth', endpoint: 'finish',
      message: 'required_auth: /api/takeover/sessions/x/finish 需要用户级凭据 grape_（GRAPE_API_TOKEN / GRAPE_AUTH_FILE / ~/.grape/config.json）',
      hint: '标准路径：request-finish → 用户确认 → 用户级会话 finish',
    },
  })
  assert.match(user, /用户级|grape_/)
  assert.match(user, /现象 → 原因 → 修复步骤/)
})

test('T13 物化失败原因码：ENOENT→git_missing、GitIgnoreError→git_check_ignore_failed、EACCES→path_not_writable，且都给修复命令', () => {
  assert.equal(failureReasonCode(Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' })), 'git_missing')
  assert.equal(failureReasonCode(new GitIgnoreError('无法确认排除')), 'git_check_ignore_failed')
  assert.equal(failureReasonCode(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })), 'path_not_writable')
  assert.equal(failureReasonCode(new Error('别的原因')), 'unclassified')
  for (const code of ['git_missing', 'git_check_ignore_failed', 'path_not_writable', 'unclassified']) {
    assert.ok(materializeRepair(code).length > 10, `${code} 必须有可执行修复文案`)
  }
  assert.match(materializeRepair('git_missing'), /git/)
})

test('T14 token 物化失败带 reason_code：符号链接路径 → token_path_symlink，原有 fail-closed 与文案不变', async () => {
  const cwd = tmp()
  try {
    const outside = tmp()
    const link = join(cwd, '.grape-takeover-token')
    symlinkSync(outside, link)
    const r = await materializeTakeoverToken('tko_x', cwd)
    assert.equal(r.status, 'failed')
    assert.equal(r.reason_code, 'token_path_symlink')
    assert.match(r.reason, /符号链接/)
    drop(outside)
  } finally { drop(cwd) }
})

test('T15 renderTakeoverDoctor：Markdown 表格 + 非 ok 项修复命令块（无 token 明文）', () => {
  const cwd = tmp()
  try {
    const res = runTakeoverDoctor({ cwd, env: {}, platform: 'linux', runGit: gitMissing })
    const md = renderTakeoverDoctor(res)
    assert.match(md, /接管前自检/)
    assert.match(md, /\| 检查 \| 状态 \| 详情 \| 修复 \|/)
    assert.match(md, /git-on-path/)
    assert.match(md, /修复/)
    assert.match(md, /下一步/)
  } finally { drop(cwd) }
})