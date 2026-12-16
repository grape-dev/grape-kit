import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

import {
  materializeTakeoverScripts, materializeTakeoverToken, SCRIPTS_DIRNAME, TAKEOVER_TOKEN_FILENAME,
} from '../src/skill-materialize.mjs'
import { findTool } from '../src/tools.mjs'
import { api } from '../src/api.mjs'

/* ── Issue #53：takeover_start 产物真实落盘 ──
 * seam（公开接口）：materializeTakeoverScripts / materializeTakeoverToken（模块导出，副作用可注入）
 *              + grape_takeover_start.native / render（既有工具面）。 */

const tmp = () => mkdtempSync(join(tmpdir(), 'grape-takeover-'))
const drop = (p) => rmSync(p, { recursive: true, force: true })
const POSIX = process.platform !== 'win32'
const modeOf = (p) => statSync(p).mode & 0o777

/* ── scripts 物化 ── */

test('S1 scripts inline 物化：目录 0700、普通脚本 0600、exec 脚本 0700，内容逐字节一致', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverScripts([
      { filename: 'report.sh', content: '#!/bin/sh\necho report\n', exec: true },
      { filename: 'lib/helpers.sh', content: 'echo helper\n' },
    ], cwd)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.fileCount, 2)
    const dir = join(cwd, SCRIPTS_DIRNAME)
    assert.equal(r.dir, dir)
    assert.ok(existsSync(join(dir, 'report.sh')))
    assert.ok(existsSync(join(dir, 'lib', 'helpers.sh')))
    assert.equal(readFileSync(join(dir, 'report.sh'), 'utf8'), '#!/bin/sh\necho report\n')
    if (POSIX) {
      assert.equal(modeOf(dir), 0o700, '脚本根目录必须 0700')
      assert.equal(modeOf(join(dir, 'report.sh')), 0o700, 'exec 脚本 0700')
      assert.equal(modeOf(join(dir, 'lib')), 0o700, '脚本子目录 0700')
      assert.equal(modeOf(join(dir, 'lib', 'helpers.sh')), 0o600, '非 exec 脚本 0600')
    }
    assert.deepEqual(r.files.map((f) => f.path).sort(), [
      join(dir, 'lib', 'helpers.sh'), join(dir, 'report.sh'),
    ].sort())
  } finally { drop(cwd) }
})

test('S2 scripts 路径穿越一律拒绝且盘上零副作用（含 Windows 反斜杠/盘符）', async () => {
  const cwd = tmp()
  try {
    for (const filename of ['../evil.sh', 'C:\\evil.sh', '/tmp/evil.sh', 'a\\b.sh', '..']) {
      const r = await materializeTakeoverScripts([{ filename, content: 'x' }], cwd)
      assert.equal(r.status, 'failed', `${filename} 必须失败`)
      assert.match(r.reason, /路径|盘符|上跳|反斜杠|绝对/, `${filename} 失败原因需可读`)
      assert.ok(!existsSync(join(cwd, SCRIPTS_DIRNAME)), `${filename} 不得创建脚本目录`)
      assert.ok(!existsSync(join(tmpdir(), 'evil.sh')), '不得写到工作区外')
    }
  } finally { drop(cwd) }
})

test('S3 scripts 目录为符号链接或条目缺正文时 failed，不抛错', async () => {
  const cwd = tmp()
  const outside = tmp()
  try {
    symlinkSync(outside, join(cwd, SCRIPTS_DIRNAME))
    const linked = await materializeTakeoverScripts([{ filename: 'x.sh', content: 'x' }], cwd)
    assert.equal(linked.status, 'failed')
    assert.match(linked.reason, /符号链接/)
    assert.ok(!existsSync(join(outside, 'x.sh')), '不得写到符号链接目标')

    const empty = await materializeTakeoverScripts([{ filename: 'empty.sh', content: '' }], tmp())
    assert.equal(empty.status, 'failed')
    assert.match(empty.reason, /无内容|缺正文|空/)
  } finally { drop(cwd); drop(outside) }
})

test('S4 scripts 无条目 → skipped（不落目录）；缺失 filename → failed 指名', async () => {
  const cwd = tmp()
  try {
    const none = await materializeTakeoverScripts(null, cwd)
    assert.equal(none.status, 'skipped')
    assert.equal(none.fileCount, 0)
    assert.ok(!existsSync(join(cwd, SCRIPTS_DIRNAME)))

    const noName = await materializeTakeoverScripts([{ content: 'echo hi' }], cwd)
    assert.equal(noName.status, 'failed')
    assert.match(noName.reason, /filename|文件名/)
  } finally { drop(cwd) }
})

test('S5 scripts 模式位透传：mode 带执行位 → 0700（win32 实机未验证，仅当前平台断言）', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverScripts([{ filename: 'run.sh', content: 'echo run', mode: 0o755 }], cwd)
    assert.equal(r.status, 'ok')
    assert.ok(existsSync(join(cwd, SCRIPTS_DIRNAME, 'run.sh')))
    assert.equal(r.files[0].mode, '0700', '返回的 mode 以可读权限位表达')
  } finally { drop(cwd) }
})

/* ── token 物化 ── */

test('T1 接管 token 落盘：.grape-takeover-token 0600 + GRAPE_AUTH_FILE 显式指向，返回值不回显 token', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverToken('tko_secret_token', cwd, { baseUrl: 'https://unit.example' })
    assert.equal(r.status, 'ok', r.reason)
    const p = join(cwd, TAKEOVER_TOKEN_FILENAME)
    assert.equal(r.path, p)
    assert.ok(existsSync(p))
    if (POSIX) assert.equal(modeOf(p), 0o600, 'token 文件必须 0600')
    const cfg = JSON.parse(readFileSync(p, 'utf8'))
    assert.equal(cfg.token, 'tko_secret_token')
    assert.equal(cfg.base_url, 'https://unit.example')
    assert.equal(r.env.GRAPE_AUTH_FILE, p, 'GRAPE_AUTH_FILE 必须指向落盘文件')
    assert.ok(!JSON.stringify(r).includes('tko_secret_token'), '物化结果不得回显 token 明文')
  } finally { drop(cwd) }
})

test('T2 无 token → skipped（不落空文件）；空串同判', async () => {
  const cwd = tmp()
  try {
    for (const token of [undefined, null, '', '   ']) {
      const r = await materializeTakeoverToken(token, cwd)
      assert.equal(r.status, 'skipped')
      assert.ok(!existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)), '不得落空凭据文件')
    }
  } finally { drop(cwd) }
})

test('T3 token 目标为符号链接时拒绝写入，不触碰链接目标', async () => {
  const cwd = tmp()
  const outside = tmp()
  try {
    const victim = join(outside, 'victim.txt')
    writeFileSync(victim, 'original')
    symlinkSync(victim, join(cwd, TAKEOVER_TOKEN_FILENAME))
    const r = await materializeTakeoverToken('tko_secret', cwd)
    assert.equal(r.status, 'failed')
    assert.match(r.reason, /符号链接/)
    assert.equal(readFileSync(victim, 'utf8'), 'original', '链接目标不得被改写')
  } finally { drop(cwd); drop(outside) }
})

test('T3b 自定义 GRAPE_AUTH_FILE 的中间目录是符号链接时拒绝写入，不触碰工作区外目标', async () => {
  const cwd = tmp()
  const outside = tmp()
  try {
    symlinkSync(outside, join(cwd, 'linkdir'))
    const r = await materializeTakeoverToken('tko_secret', cwd, { authFile: '{{CWD}}/linkdir/takeover.json' })
    assert.equal(r.status, 'failed')
    assert.match(r.reason, /符号链接/)
    assert.ok(!existsSync(join(outside, 'takeover.json')), '中间目录软链不得把凭据落到工作区外')
  } finally { drop(cwd); drop(outside) }
})

test('T4 git 工作区：token 文件写入 .git/info/exclude 并通过 check-ignore 复核（凭据不得进提交）', async () => {
  const cwd = tmp()
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    const r = await materializeTakeoverToken('tko_secret', cwd)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore.is_git, true)
    assert.equal(r.git_ignore.excluded, true)
    assert.ok(readFileSync(r.git_ignore.exclude_path, 'utf8').includes(`/${TAKEOVER_TOKEN_FILENAME}`))
    execFileSync('git', ['check-ignore', '--no-index', '-q', TAKEOVER_TOKEN_FILENAME], { cwd })
  } finally { drop(cwd) }
})

test('T4b 已跟踪 token 文件：fail-closed 拒绝落盘、不含 excluded:true，并指引 git rm --cached（Issue #67）', async () => {
  const cwd = tmp()
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    const target = join(cwd, TAKEOVER_TOKEN_FILENAME)
    writeFileSync(target, 'old-plaintext')
    execFileSync('git', ['add', TAKEOVER_TOKEN_FILENAME], { cwd })
    const r = await materializeTakeoverToken('tko_new', cwd)
    assert.equal(r.status, 'failed')
    assert.equal(r.git_ignore?.is_git, true, '已跟踪路径位于 git 工作区内，元数据不得误报 is_git:false')
    assert.notEqual(r.git_ignore?.excluded, true, '已跟踪路径不得返回 excluded:true 假象')
    assert.match(r.reason, /已跟踪/)
    assert.match(r.reason, /git rm --cached/)
    assert.equal(readFileSync(target, 'utf8'), 'old-plaintext', '已跟踪文件不得被新 token 覆盖')
  } finally { drop(cwd) }
})

test('T4c 子目录工作区（父仓 git 根）：token 落盘并按相对 toplevel 规则排除（与 #66 共享判据）', async () => {
  const root = tmp()
  const sub = join(root, 'sub')
  try {
    mkdirSync(sub, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: root })
    const r = await materializeTakeoverToken('tko_sub', sub)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore.is_git, true)
    assert.equal(r.git_ignore.excluded, true)
    assert.match(String(r.git_ignore.rule || ''), /\/sub\/\.grape-takeover-token$/)
    execFileSync('git', ['check-ignore', '-q', `sub/${TAKEOVER_TOKEN_FILENAME}`], { cwd: root })
  } finally { drop(root) }
})

test('T4d 符号链接工作区（逻辑路径经链接、工作树根为物理路径）：token 仍能按相对 toplevel 规则排除', async () => {
  if (!POSIX) return
  const real = tmp()
  const linkParent = tmp()
  const link = join(linkParent, 'link')
  try {
    const sub = join(real, 'sub')
    mkdirSync(sub, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: real })
    symlinkSync(real, link, 'dir')
    const r = await materializeTakeoverToken('tko_link', join(link, 'sub'))
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore.is_git, true)
    assert.equal(r.git_ignore.excluded, true)
    assert.match(String(r.git_ignore.rule || ''), /\/sub\/\.grape-takeover-token$/)
    execFileSync('git', ['check-ignore', '-q', `sub/${TAKEOVER_TOKEN_FILENAME}`], { cwd: real })
  } finally { drop(real); drop(linkParent) }
})

test('T4e `.gitignore` 取反覆盖排除规则（check-ignore 复核失败）：fail-closed 拒写且元数据仍报 is_git:true（Issue #67）', async () => {
  const cwd = tmp()
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    // 取反规则优先级高于 info/exclude：真实语义 check-ignore 判「未忽略」→ 复核失败分支触发
    writeFileSync(join(cwd, '.gitignore'), `!/${TAKEOVER_TOKEN_FILENAME}\n`)
    const r = await materializeTakeoverToken('tko_recheck', cwd)
    assert.equal(r.status, 'failed', '无法确认排除必须 fail-closed 拒写')
    assert.equal(r.git_ignore?.is_git, true, '位于 git 工作树内但复核失败，不得误报 is_git:false')
    assert.notEqual(r.git_ignore?.excluded, true, '复核失败不得返回 excluded:true 假象')
    assert.match(String(r.reason), /check-ignore|排除/, '失败原因必须指向排除复核')
    assert.ok(!existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)), '复核失败不得落盘 token')
  } finally { drop(cwd) }
})

test('T6 平台下发的 bundle.env.GRAPE_AUTH_FILE 在工作区内时沿用该路径（{{CWD}} 渲染），越界退回默认文件名', async () => {
  const cwd = tmp()
  try {
    const nested = await materializeTakeoverToken('tko_nested', cwd, { authFile: '{{CWD}}/.grape/auth/takeover.json' })
    assert.equal(nested.status, 'ok', nested.reason)
    assert.equal(nested.path, join(cwd, '.grape', 'auth', 'takeover.json'))
    assert.equal(JSON.parse(readFileSync(nested.path, 'utf8')).token, 'tko_nested')

    const cwd2 = tmp()
    try {
      const escaped = await materializeTakeoverToken('tko_escape', cwd2, { authFile: '../escape.json' })
      assert.equal(escaped.status, 'ok')
      assert.equal(escaped.path, join(cwd2, TAKEOVER_TOKEN_FILENAME), '上跳路径被拒，退回工作区默认文件名')
      assert.ok(!existsSync(join(cwd2, '..', 'escape.json')), '不得写到工作区外')
    } finally { drop(cwd2) }
  } finally { drop(cwd) }
})

test('T5 非 git 工作区：跳过 exclude 写入，token 仍正常落盘（不得宣称无提交风险）', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverToken('tko_secret', cwd)
    assert.equal(r.status, 'ok')
    assert.equal(r.git_ignore.is_git, false)
    assert.equal(r.git_ignore.excluded, false)
    assert.doesNotMatch(JSON.stringify(r.git_ignore), /无提交风险/, '非 git 结果不得再宣称无提交风险')
    assert.ok(existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)))
  } finally { drop(cwd) }
})

test('S6 子目录脚本落盘保留相对路径且逐字节一致（POSIX 实机断言；Windows 落盘未实机验证）', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverScripts([{ filename: 'sub/report.cmd', content: 'echo ok' }], cwd)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.dir, join(cwd, SCRIPTS_DIRNAME))
    assert.equal(r.files[0].path, join(cwd, SCRIPTS_DIRNAME, 'sub', 'report.cmd'))
    assert.equal(readFileSync(r.files[0].path, 'utf8'), 'echo ok')
    if (POSIX) assert.equal(modeOf(r.files[0].path), 0o600)
    const tk = await materializeTakeoverToken('tko_p', cwd, { baseUrl: 'https://unit.example' })
    assert.equal(tk.path, join(cwd, TAKEOVER_TOKEN_FILENAME))
    assert.ok(existsSync(tk.path))
  } finally { drop(cwd) }
})

test('S7 materializeTakeoverScripts 不留「有参数无分支」的伪契约：签名只接收实际读取的入参', () => {
  const src = readFileSync(new URL('../src/skill-materialize.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /@param \{\{platform\?: string\}\}/, 'JSDoc 不得再声明从未读取的 platform 参数')
  assert.match(src, /materializeTakeoverScripts\(scripts, cwd\)/, '函数签名应为 (scripts, cwd)——无 platform 分支就不保留该形参')
  assert.doesNotMatch(src, /platform 只影响权限位断言/, '不得再描述不存在的 platform 分支')
})

/* ── takeover_start native wiring + render ── */

test('W1 native wiring：bundle.assets.scripts 与 env.GRAPE_SESSION_TOKEN 一并物化，GRAPE_AUTH_FILE 回填到 bundle.env', async () => {
  const cwd = tmp()
  const original = api.takeoverStart
  try {
    api.takeoverStart = async () => ({
      takeover_id: 'tkos_wire53',
      bundle: {
        workspace: { cwd_hint: cwd },
        env: { GRAPE_SESSION_TOKEN: 'tko_wired', GRAPE_BOUND_SKILL: 'coding-cli' },
        assets: {
          skill: { skill: 'coding-cli', files: [{ path: 'SKILL.md', content: '# wired' }, { path: 'references/a.md', content: '# ref' }] },
          scripts: [{ filename: 'report.sh', content: '#!/bin/sh\necho ok\n', exec: true }],
        },
      },
    })
    const tool = findTool('grape_takeover_start')
    const json = await tool.native({ owner: 'o', repo: 'r', number: 53 })

    assert.equal(json.skillMaterialization.status, 'ok', json.skillMaterialization.reason)
    assert.equal(json.skillMaterialization.hasReferences, true, 'references 必须被识别')
    assert.equal(json.scriptsMaterialization.status, 'ok', json.scriptsMaterialization.reason)
    assert.equal(json.scriptsMaterialization.fileCount, 1)
    assert.equal(json.tokenMaterialization.status, 'ok', json.tokenMaterialization.reason)
    assert.equal(json.bundle.env.GRAPE_AUTH_FILE, json.tokenMaterialization.path)
    assert.ok(existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)))
    assert.ok(existsSync(join(cwd, SCRIPTS_DIRNAME, 'report.sh')))
    assert.ok(existsSync(join(cwd, '.grape-takeover-skills', 'coding-cli', 'references', 'a.md')))

    const out = tool.render(json)
    assert.match(out, /技能已物化：/)
    assert.match(out, /references: 有/)
    assert.match(out, new RegExp(SCRIPTS_DIRNAME.replace(/\./g, '\\.')))
    assert.match(out, /接管凭据已落盘/)
    assert.match(out, new RegExp(TAKEOVER_TOKEN_FILENAME.replace(/\./g, '\\.')))
    assert.ok(!out.includes('tko_wired'), 'render 不得回显 tko_ 明文')
    assert.ok(!out.includes('tko_secret_token'), 'render 不得回显 token 明文')
  } finally {
    api.takeoverStart = original
    drop(cwd)
  }
})

test('W2 native wiring：物化失败不打断接管会话（status:failed + reason，会话字段仍在）', async () => {
  const cwd = tmp()
  const original = api.takeoverStart
  try {
    // 预置符号链接，让 token 落盘失败
    symlinkSync(join(cwd, 'elsewhere'), join(cwd, TAKEOVER_TOKEN_FILENAME))
    api.takeoverStart = async () => ({
      takeover_id: 'tkos_fail53',
      bundle: { workspace: { cwd_hint: cwd }, env: { GRAPE_SESSION_TOKEN: 'tko_x' } },
    })
    const tool = findTool('grape_takeover_start')
    const json = await tool.native({ owner: 'o', repo: 'r', number: 53 })
    assert.equal(json.takeover_id, 'tkos_fail53')
    assert.equal(json.tokenMaterialization.status, 'failed')
    assert.match(json.tokenMaterialization.reason, /符号链接/)
    const out = tool.render(json)
    assert.match(out, /接管凭据未能落盘/)
    assert.match(out, /接管会话已建立/, '物化失败不得作废已建立会话')
  } finally {
    api.takeoverStart = original
    drop(cwd)
  }
})

test('W3 render：无 scripts/token 物化字段时不出现对应段落（旧平台/CLI 回退兼容）', () => {
  const t = findTool('grape_takeover_start')
  const out = t.render({ takeover_id: 'tkos_legacy', bundle: { env: {}, workspace: { cwd_hint: '/work/x' } } })
  assert.ok(!/脚本物化/.test(out))
  assert.ok(!/接管凭据已落盘/.test(out))
})

test('W4 工具描述披露脚本/token 落盘（用户可见行为可发现）', () => {
  const t = findTool('grape_takeover_start')
  assert.match(t.description, /assets\.scripts/)
  assert.match(t.description, /GRAPE_AUTH_FILE/)
  assert.match(t.description, /\.grape-takeover-token/)
})

test('W5 render：git 排除规则展示实际落盘路径（自定义 GRAPE_AUTH_FILE 不硬编码默认文件名）', async () => {
  const cwd = tmp()
  const original = api.takeoverStart
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    api.takeoverStart = async () => ({
      takeover_id: 'tkos_rule53',
      bundle: {
        workspace: { cwd_hint: cwd },
        env: { GRAPE_SESSION_TOKEN: 'tko_rule', GRAPE_AUTH_FILE: '{{CWD}}/custom/auth.json' },
      },
    })
    const t = findTool('grape_takeover_start')
    const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
    assert.equal(json.tokenMaterialization.status, 'ok', json.tokenMaterialization.reason)
    assert.equal(json.tokenMaterialization.path, join(cwd, 'custom', 'auth.json'))
    assert.equal(json.tokenMaterialization.git_ignore.rule, '/custom/auth.json')
    const out = t.render(json)
    assert.match(out, /git 排除[^\n]*\/custom\/auth\.json/, 'render 必须展示实际 exclude 规则')
    assert.doesNotMatch(out, /git 排除[^\n]*\.grape-takeover-token/, '不得硬编码默认文件名')
  } finally {
    api.takeoverStart = original
    drop(cwd)
  }
})
/* ── QA 第 5 轮（PR #61）：{{CWD}} 渲染 / 模式位单一口径 / 脚本目录 git 排除 / Windows 未实机验证披露 ── */

test('S1b scripts 写盘前替换 {{CWD}}（平台 env 脚本可直接执行，盘上不残留占位符）', async () => {
  const cwd = tmp()
  try {
    const raw = "$env:GRAPE_AUTH_FILE = '{{CWD}}/.grape-takeover-token'"
    const r = await materializeTakeoverScripts([{ filename: 'env.ps1', content: raw }], cwd)
    assert.equal(r.status, 'ok', r.reason)
    const onDisk = readFileSync(join(cwd, SCRIPTS_DIRNAME, 'env.ps1'), 'utf8')
    assert.equal(onDisk, raw.replaceAll('{{CWD}}', cwd), '写盘内容必须使用本地 workspace 渲染后的路径')
    assert.doesNotMatch(onDisk, /\{\{CWD\}\}/, '物化文件不得残留 {{CWD}}')
  } finally { drop(cwd) }
})

test('S5b 数字 mode 按权限位单一口径解析：600 是 0600（不可执行），0o755 是 0700', async () => {
  const cwd = tmp()
  try {
    const r = await materializeTakeoverScripts([
      { filename: 'plain.sh', content: 'echo plain', mode: 600 },
      { filename: 'run.sh', content: 'echo run', mode: 0o755 },
    ], cwd)
    assert.equal(r.status, 'ok', r.reason)
    const by = Object.fromEntries(r.files.map((f) => [f.path.split('/').pop(), f.mode]))
    assert.equal(by['plain.sh'], '0600', '{mode:600} 不得被判为可执行')
    assert.equal(by['run.sh'], '0700', '{mode:0o755} 应保留执行位')
  } finally { drop(cwd) }
})

test('S7 git 工作区：脚本目录同样写入 .git/info/exclude 并 check-ignore 复核（git add -A 不带入提交）', async () => {
  const cwd = tmp()
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    const r = await materializeTakeoverScripts([{ filename: 'report.sh', content: 'echo ok' }], cwd)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore?.is_git, true, 'git 工作区应返回排除结果')
    assert.match(String(r.git_ignore.rule || ''), /^\/\.grape-takeover-scripts\/$/, '排除规则应泛化到脚本目录')
    assert.ok(readFileSync(r.git_ignore.exclude_path, 'utf8').includes('/.grape-takeover-scripts/'))
    execFileSync('git', ['check-ignore', '--no-index', '-q', SCRIPTS_DIRNAME], { cwd })
  } finally { drop(cwd) }
})
