/**
 * Issue #84 · 接管前自检（doctor --takeover / grape_takeover_doctor）
 *
 * seam（公开接口）：
 *   - `src/takeover-doctor.mjs` 的 `runTakeoverDoctor` / `parseAuthFileText` / `resolveTakeoverTokenPath`
 *     （纯检查，依赖全部可注入：env / platform / cwd / runGit / writeProbe）；
 *   - `src/render.mjs` 的 `renderTakeoverDoctor` / `renderRequiredAuth`（回执翻译）/ `materializeRepair`；
 *   - `src/skill-materialize.mjs` 的失败原因码 `failureReasonCode` 与 `reason_code` 字段。
 *
 * 覆盖：六类检查各自 ok/warn/fail/unknown 四态、只读无副作用、修复命令可复制、
 *      required_auth 现象→原因→修复翻译、Windows（C:\\ / MSYS）token 路径解析、理由码映射。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  TAKEOVER_CHECK_IDS, parseAuthFileText, resolveTakeoverTokenPath, runTakeoverDoctor,
} from '../src/takeover-doctor.mjs'
import { materializeRepair, renderRequiredAuth, renderTakeoverDoctor } from '../src/render.mjs'
import { failureReasonCode, materializeTakeoverScripts, materializeTakeoverToken } from '../src/skill-materialize.mjs'
import { GitIgnoreError } from '../src/git-ignore.mjs'
import { resolveSessionCredentials } from '../src/api.mjs'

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

/* ── 六类检查：结构 + 四态 ─────────────────────────────── */

test('T1 六类检查齐备，每项返回 {id,status,detail,repair}，四态后汇总 verdict', () => {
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

/* QA 第 1 轮 P1（Critical）：GRAPE_AUTH_FILE 指向工作区之外时只降级 warn，**照常解析**——
 * 运行时 resolveSessionCredentials 能读该文件，预检若跳过解析就会误报 session-credential fail。 */
test('T4b token-file：GRAPE_AUTH_FILE 越界 → warn 但仍解析，session-credential 不得误报 fail', () => {
  const cwd = tmp()
  const outside = tmp()
  try {
    const p = join(outside, 'auth.json')
    writeFileSync(p, JSON.stringify({ token: 'tko_outsideToken123', base_url: 'https://x' }), { mode: 0o600 })
    try { chmodSync(p, 0o600) } catch { /* win32 */ }
    const res = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk })
    const tf = checkOf(res, 'token-file')
    assert.equal(tf.status, 'warn', '越界只降级 warn（不是 ok，也不是 fail）')
    assert.match(tf.detail, /工作区之外|越界/)
    assert.doesNotMatch(tf.detail, /解析不出|解析失败/, '越界不得跳过解析')
    const sc = checkOf(res, 'session-credential')
    assert.equal(sc.status, 'ok', '运行时能读的凭据，预检不得判缺失')
    assert.match(sc.detail, /文件|GRAPE_AUTH_FILE/)
    assert.notEqual(res.verdict, 'fail', '越界文件不得把整体判 FAIL')
  } finally { drop(cwd); drop(outside) }
})

test('T5 token-file：单行纯 token 文本与运行时同口径可用（ok）；无 token 文件 → warn（不误报 FAIL）', () => {
  const cwd = tmp()
  const empty = tmp()
  try {
    const p = writeAuth(cwd, 'tko_plainTextToken999\n')
    const text = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(text.status, 'ok', '运行时文件通道自 #106 支持纯文本，预检同口径不得判 fail')
    assert.doesNotMatch(text.detail, /tko_plainTextToken999/, '不得回显明文 token')

    const absent = checkOf(runTakeoverDoctor({ cwd: empty, env: {}, platform: 'linux', runGit: gitOk }), 'token-file')
    assert.equal(absent.status, 'warn')
    assert.match(absent.repair, /GRAPE_AUTH_FILE|takeover_start/)
  } finally { drop(cwd); drop(empty) }
})

test('T6 session-credential：env tko_ 命中（掩码）/ 文件通道命中 / 无凭据 unknown（不误判 FAIL）/ 用户级 token 判 fail', () => {
  const cwd = tmp()
  const empty = tmp()
  try {
    const envHit = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_sessionToken123' }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(envHit.status, 'ok')
    assert.ok(!envHit.detail.includes('tko_sessionToken123'), '必须掩码')
    assert.ok(envHit.detail.includes('*******'), '掩码应统一为固定 *******')
    assert.ok(!envHit.detail.includes('tko_se'), '不得回显 slice(0,6) 前缀')
    assert.ok(!envHit.detail.includes('tko_sessionToken123'.slice(0, 8)), '不得回显 slice(0,8) 前缀')
    assert.ok(!envHit.detail.includes('tk****'), '不得再出现首尾 2 位+星')

    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_fromFile123456' }))
    const fileHit = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(fileHit.status, 'ok')
    assert.match(fileHit.detail, /文件|file|GRAPE_AUTH_FILE/)

    // P3：无 token 文件且无 env = 未开始接管（不是配置错误）→ unknown，且指引先 takeover_start
    const absent = checkOf(runTakeoverDoctor({ cwd: empty, env: {}, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(absent.status, 'unknown', '全新环境不得判 FAIL')
    assert.match(absent.repair, /takeover_start/)

    // 已有接管落盘但未指向（GRAPE_AUTH_FILE 未设置）→ warn：凭据在盘上，当前进程读不到
    const landed = join(cwd, '.grape-takeover-token')
    writeAuth(cwd, JSON.stringify({ token: 'tko_landedToken12345' }))
    const wake = checkOf(runTakeoverDoctor({ cwd, env: {}, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(wake.status, 'warn', '已落盘未指向应为 warn（给 export 指引），不是 fail')
    assert.match(wake.repair, /GRAPE_AUTH_FILE|GRAPE_SESSION_TOKEN/)
    assert.ok(landed)

    // 文件解析失败 → fail（内容类错误，需重写文件）
    writeAuth(cwd, '{broken-json')
    const broken = checkOf(runTakeoverDoctor({ cwd, env: {}, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(broken.status, 'fail')
    assert.match(broken.repair, /takeover_start|JSON|token/)

    const p2 = writeAuth(cwd, JSON.stringify({ token: 'grape_userKey123456' }))
    const wrong = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: p2, GRAPE_API_TOKEN: 'grape_userKey123456' }, platform: 'linux', runGit: gitOk }), 'session-credential')
    assert.equal(wrong.status, 'fail')
    assert.match(wrong.repair, /tko_/)
  } finally { drop(cwd); drop(empty) }
})

test('T7 runtime-env：node<20 fail；工作区不可写 fail（可注入探针）；win32 无 MSYS warn；工作区不存在 unknown', () => {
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

    // P5：工作区不存在时不得因为「跳过 writeProbe」误报 ok
    const ghost = join(cwd, 'no-such-workspace')
    const missing = checkOf(runTakeoverDoctor({ cwd: ghost, env: { GRAPE_SESSION_TOKEN: 'tko_a' }, platform: 'linux', runGit: gitOk }), 'runtime-env')
    assert.equal(missing.status, 'unknown')
    assert.match(missing.detail, /不存在/)
    assert.match(missing.repair, /workspace|路径/)

    // GUI/CLI 形态判别：POSIX 有 SHELL 记为 CLI shell；win32 非 MSYS 记为 GUI/PowerShell
    const cliForm = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a', SHELL: '/bin/bash' }, platform: 'linux', runGit: gitOk }), 'runtime-env')
    assert.match(cliForm.detail, /bash/)
    const winForm = checkOf(runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'tko_a', PSModulePath: 'C:\\Windows\\Modules' }, platform: 'win32', runGit: gitOk }), 'runtime-env')
    assert.match(winForm.detail, /PowerShell|GUI/)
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
  assert.equal(text.form, 'text')
  assert.equal(text.token, 'tko_textToken', '单行纯 token 文本可读（#106 双形态）')
  assert.equal(text.error, '')

  const multi = parseAuthFileText('tko_textToken\nsecond-line\n')
  assert.equal(multi.token, '', '多行非 JSON 无法解析，fail-closed')
  assert.ok(multi.error)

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

/* QA 第 1 轮 H2：内容类失败不得复用路径类原因码——reason_code 与修复文案须一一对应 */
test('T16 脚本物化失败原因码按真实原因拆分：正文缺失 / 占位符残留 / 超限 / 路径非法各自独立', async () => {
  const cwd = tmp()
  try {
    const noBody = await materializeTakeoverScripts([{ filename: 'run.sh', content: '' }], cwd)
    assert.equal(noBody.reason_code, 'scripts_body_missing')

    const residueDir = join(cwd, '{{CWD}}')
    mkdirSync(residueDir)
    const residue = await materializeTakeoverScripts([{ filename: 'run.sh', content: 'echo {{CWD}}' }], residueDir)
    assert.equal(residue.reason_code, 'scripts_cwd_unrendered')

    const huge = await materializeTakeoverScripts([{ filename: 'big.sh', content: 'x'.repeat(1024 * 1024 + 1) }], cwd)
    assert.equal(huge.reason_code, 'scripts_too_large')

    const abs = await materializeTakeoverScripts([{ filename: '/etc/passwd', content: 'echo hi' }], cwd)
    assert.equal(abs.reason_code, 'scripts_path_invalid')

    // 修复文案逐码对应：内容类失败不得再贴「改 filename」的路径类指引
    assert.doesNotMatch(materializeRepair('scripts_body_missing'), /filename|路径非法/)
    assert.match(materializeRepair('scripts_body_missing'), /正文|内容/)
    assert.doesNotMatch(materializeRepair('scripts_too_large'), /filename|路径非法/)
    assert.match(materializeRepair('scripts_too_large'), /字节|上限/)
    assert.match(materializeRepair('scripts_cwd_unrendered'), /占位符|\{\{CWD\}\}/)
    assert.match(materializeRepair('scripts_path_invalid'), /filename|路径/)
    for (const code of ['scripts_body_missing', 'scripts_cwd_unrendered', 'scripts_too_large']) {
      assert.ok(materializeRepair(code).length > 10, `${code} 必须有可执行修复文案`)
    }
  } finally { drop(cwd) }
})

/* QA 第 1 轮 P4：随包脚本侧 token 口径必须与检查/运行时统一（GRAPE_AUTH_FILE 取 token 字段） */
test('T17 接管脚本 _lib 从 GRAPE_AUTH_FILE 解析 token（会话/用户级分流，不把整段 JSON 当 Bearer）', async () => {
  const { resolveCreds, resolveUserToken } = await import('../skills/grape-remote/scripts/takeover/_lib.mjs')
  const dir = tmp()
  const saved = { session: process.env.GRAPE_SESSION_TOKEN, api: process.env.GRAPE_API_TOKEN, auth: process.env.GRAPE_AUTH_FILE, home: process.env.GRAPE_HOME, base: process.env.GRAPE_BASE_URL }
  try {
    delete process.env.GRAPE_SESSION_TOKEN
    delete process.env.GRAPE_API_TOKEN
    delete process.env.GRAPE_BASE_URL
    process.env.GRAPE_HOME = dir
    delete process.env.GRAPE_AUTH_FILE
    const auth = join(dir, 'auth.json')

    // 接管落盘文件（JSON）→ session token 必须命中，不得回退 GRAPE_API_TOKEN
    writeFileSync(auth, JSON.stringify({ token: 'tko_scriptToken12345', base_url: 'https://x' }))
    process.env.GRAPE_AUTH_FILE = auth
    assert.equal(resolveCreds().token, 'tko_scriptToken12345', '脚本必须经 GRAPE_AUTH_FILE 取 token 字段')
    assert.equal(resolveUserToken().token, '', '会话级 token 不是用户级凭据')

    // 用户级 auth 文件 → finish 侧命中，会话端点不得误用
    writeFileSync(auth, JSON.stringify({ token: 'grape_scriptUserKey1', base_url: 'https://x' }))
    assert.equal(resolveCreds().token, '', '用户级凭据不得被会话端点使用（会 required_auth）')
    assert.equal(resolveUserToken().token, 'grape_scriptUserKey1')

    // env 会话凭据优先于文件
    writeFileSync(auth, JSON.stringify({ token: 'grape_scriptUserKey1' }))
    process.env.GRAPE_SESSION_TOKEN = 'tko_envWins123456'
    assert.equal(resolveCreds().token, 'tko_envWins123456')
    assert.equal(resolveCreds().source, 'env:GRAPE_SESSION_TOKEN')

    // #106 双形态：纯 token 文本文件脚本侧同样可读（分身份：tko_ 会话级 / grape_ 用户级）
    delete process.env.GRAPE_SESSION_TOKEN
    writeFileSync(auth, 'tko_plainScriptToken99\n')
    assert.equal(resolveCreds().token, 'tko_plainScriptToken99', '纯 token 文本脚本侧可读（会话级）')
    assert.equal(resolveUserToken().token, '', 'tko_ 纯文本不得当用户级凭据')
    writeFileSync(auth, 'grape_plainScriptKey99\n')
    assert.equal(resolveCreds().token, '', 'grape_ 纯文本不得当会话级凭据')
    assert.equal(resolveUserToken().token, 'grape_plainScriptKey99', '纯 token 文本脚本侧可读（用户级）')
    // 多行非 JSON fail-closed
    writeFileSync(auth, 'tko_plainScriptToken99\nsecond-line\n')
    assert.equal(resolveCreds().token, '', '多行非 JSON 不得当会话凭据')
    assert.equal(resolveUserToken().token, '', '多行非 JSON 不得当用户级凭据')
  } finally {
    for (const [k, v] of Object.entries({ GRAPE_SESSION_TOKEN: saved.session, GRAPE_API_TOKEN: saved.api, GRAPE_AUTH_FILE: saved.auth, GRAPE_HOME: saved.home, GRAPE_BASE_URL: saved.base })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
    drop(dir)
  }
})

/* QA 第 2 轮 R1（Required·Spec）：判据分支顺序——env 有值但错类时，运行时仍可经
 * GRAPE_AUTH_FILE 命中文件通道；预检先判 direct 会把可用环境短路成假 FAIL。 */
test('T18 session-credential 判据顺序：env 用户级 + GRAPE_AUTH_FILE 有 tko_ → 运行时命中文件通道，预检 ok', () => {
  const cwd = tmp()
  try {
    const p = writeAuth(cwd, JSON.stringify({ token: 'tko_fileChannelToken1', base_url: 'https://x' }))
    const env = { GRAPE_SESSION_TOKEN: 'grape_userLevelKey1', GRAPE_AUTH_FILE: p }
    // 运行时同口径交叉验证：文件通道命中会话级凭据
    const runtime = resolveSessionCredentials(env)
    assert.equal(runtime.token, 'tko_fileChannelToken1', '运行时必须命中文件通道')
    assert.match(runtime.source, /^file:/)

    const res = runTakeoverDoctor({ cwd, env, platform: 'linux', runGit: gitOk })
    const sc = checkOf(res, 'session-credential')
    assert.equal(sc.status, 'ok', `运行时可用，预检不得假 FAIL（实际 ${sc.status}: ${sc.detail}）`)
    assert.match(sc.detail, /文件|file|GRAPE_AUTH_FILE/)
    assert.ok(!sc.detail.includes('tko_fileChannelToken1'), '必须掩码')
    assert.notEqual(res.verdict, 'fail')

    // 对照：env 错类且文件通道无会话级凭据 → 仍然 fail（不因修顺序而漏判）
    const userFile = writeAuth(cwd, JSON.stringify({ token: 'grape_onlyUserKey1' }))
    const bad = runTakeoverDoctor({ cwd, env: { GRAPE_SESSION_TOKEN: 'grape_userLevelKey1', GRAPE_AUTH_FILE: userFile }, platform: 'linux', runGit: gitOk })
    assert.equal(checkOf(bad, 'session-credential').status, 'fail')
  } finally { drop(cwd) }
})

/* QA 第 2 轮 R2（Required·Spec）：默认 git 探针不得拿可能不存在的 workspace 当 cwd——
 * ghost cwd 会让 spawnSync 先报 ENOENT，把「本机 git 可用」误判成 git 缺失。 */
test('T19 默认 git 探针：ghost 工作区实跑仍判 git-on-path ok，并标注工作区不存在（区分 cwd 缺失与 git 缺失）', () => {
  const cwd = tmp()
  try {
    const ghost = join(cwd, 'no-such-workspace')
    const res = runTakeoverDoctor({ cwd: ghost, env: { GRAPE_SESSION_TOKEN: 'tko_ghostProbe12345' }, platform: 'linux' })
    const git = checkOf(res, 'git-on-path')
    assert.equal(git.status, 'ok', `本机 git 可用，不得因 ghost cwd 判缺失（实际 ${git.detail}）`)
    assert.match(git.detail, /git version/i)
    assert.match(git.detail, /不存在/, '必须显式说明工作区不存在，与「git 缺失」区分')
    assert.equal(checkOf(res, 'runtime-env').status, 'unknown')
  } finally { drop(cwd) }
})

/* QA 第 2 轮 R3（Required·Spec）：已跟踪凭据路径的 reason_code 必须沿真实物化调用链产出
 * git_check_ignore_failed——异常包装后 instanceof 会失效，包装必须保留 cause/标记。 */
test('T20 已跟踪 .grape-takeover-token 物化：真实调用链产出 git_check_ignore_failed（包装不吞码）', async () => {
  const cwd = tmp()
  try {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    git('init', '-q')
    git('config', 'user.email', 'qa@example.com')
    git('config', 'user.name', 'QA')
    writeFileSync(join(cwd, '.grape-takeover-token'), 'seed-tracked-file\n')
    git('add', '-f', '.grape-takeover-token')
    git('commit', '-qm', 'track token file')

    const r = await materializeTakeoverToken('tko_trackedPath12345', cwd)
    assert.equal(r.status, 'failed', '已跟踪路径必须 fail-closed')
    assert.equal(r.reason_code, 'git_check_ignore_failed', `原因码须为 git_check_ignore_failed（实际 ${r.reason_code}）`)
    assert.match(r.reason, /git rm --cached/)
    assert.match(materializeRepair(r.reason_code), /git rm --cached/)
  } finally { drop(cwd) }
})

/* #106：纯 token 文本已升级为受支持的双形态之一——运行时/脚本/预检必须两侧一致地命中；
 * 多行非 JSON 才是 fail-closed（预检 fail 且运行时拿不到 token）。 */
test('T21 纯 token 文本两侧一致：运行时/脚本命中 → 预检 token-file 与 session-credential 均 ok', () => {
  const cwd = tmp()
  const outside = tmp()
  try {
    const p = join(outside, 'auth.txt')
    writeFileSync(p, 'tko_plainTextToken999\n', { mode: 0o600 })
    try { chmodSync(p, 0o600) } catch { /* win32 */ }
    const env = { GRAPE_AUTH_FILE: p }

    // 运行时参考口径：文件通道拿到纯文本 token（#106 双形态）
    assert.equal(resolveSessionCredentials(env).token, 'tko_plainTextToken999', '运行时文件通道支持单行纯文本')

    const inside = join(cwd, '.grape-takeover-token')
    writeFileSync(inside, 'tko_plainTextToken999\n', { mode: 0o600 })
    const res = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: inside }, platform: 'linux', runGit: gitOk })
    const tf = checkOf(res, 'token-file')
    assert.equal(tf.status, 'ok', '运行时支持的形态预检同口径判 ok')
    assert.doesNotMatch(tf.detail, /tko_plainTextToken999/, '不得回显明文')
    assert.equal(checkOf(res, 'session-credential').status, 'ok')

    const bad = join(outside, 'bad.txt')
    writeFileSync(bad, 'line_one\nline_two\n', { mode: 0o600 })
    const resBad = runTakeoverDoctor({ cwd, env: { GRAPE_AUTH_FILE: bad }, platform: 'linux', runGit: gitOk })
    assert.equal(checkOf(resBad, 'token-file').status, 'fail', '多行非 JSON fail-closed')
    assert.equal(checkOf(resBad, 'session-credential').status, 'fail')
    assert.equal(resBad.verdict, 'fail')
  } finally { drop(cwd); drop(outside) }
})