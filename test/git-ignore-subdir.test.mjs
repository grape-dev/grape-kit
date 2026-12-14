import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

import { findTool } from '../src/tools.mjs'
import {
  materializeTakeoverScripts, materializeTakeoverToken, SCRIPTS_DIRNAME, TAKEOVER_TOKEN_FILENAME,
} from '../src/skill-materialize.mjs'

/* ── Issue #66：git 排除门子目录盲区回归 ──
 * seam（公开接口）：materializeTakeoverToken / materializeTakeoverScripts（模块导出）
 *              + grape_git_credential.native / render（既有工具面）。
 * 判据以「父仓 git add -A 后暂存区」为准，不以 is_git 单独判定（防只换判据的假修复）。
 * 全程 fake 凭据，无真实凭据参与。 */

const POSIX = process.platform !== 'win32'
const NOW = Math.floor(Date.now() / 1000)
const FAKE_TOKEN = 'tko_fake_NOT_A_REAL_CREDENTIAL'
const FAKE_PASSWORD = 'fake_password_NOT_A_REAL_CREDENTIAL'

const tmp = () => mkdtempSync(join(tmpdir(), 'gk-ignore-subdir-'))
const drop = (p) => rmSync(p, { recursive: true, force: true })
const askpassOf = (ws) => join(ws, '.grape', POSIX ? 'git-askpass.sh' : 'git-askpass.cmd')

function initRepo(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'fake@example.invalid'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'fake'], { cwd: dir })
}

/** fake api：会话绑定 acme/demo，工作区由 __ws 注入；不访问真实服务端 */
function fakeApi(ws) {
  return {
    takeoverGet: async () => ({
      session: { id: 'tkos_sub', agent_type: 'coding', repo_key: 'gitcode:acme/demo', workspace: { cwd_hint: ws } },
    }),
    gitCredential: async () => ({
      provider: 'gitcode', username: 'x-access-token', password: FAKE_PASSWORD,
      clone_url: 'https://gitcode.com/acme/demo.git', expires_in: '600',
    }),
  }
}

const runCred = (args, deps = {}) => findTool('grape_git_credential').run(args, deps)

/** 父仓 + 子目录工作区（monorepo 形态） */
function makeParentSubdir() {
  const root = tmp()
  const parent = join(root, 'parent')
  const ws = join(parent, 'issues', '66')
  mkdirSync(ws, { recursive: true })
  initRepo(parent)
  writeFileSync(join(parent, 'README.md'), 'root\n')
  execFileSync('git', ['add', 'README.md'], { cwd: parent })
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: parent })
  return { root, parent, ws }
}

function staged(parent) {
  execFileSync('git', ['add', '-A'], { cwd: parent })
  const names = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: parent, encoding: 'utf8' })
  const patch = execFileSync('git', ['diff', '--cached', '--unified=0'], { cwd: parent, encoding: 'utf8' })
  return { names, patch }
}

function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} 必须存在`)
  const end = source.indexOf('\n}', start)
  assert.notEqual(end, -1, `${name} 函数体必须以行首 } 结束`)
  return source.slice(start, end + 2)
}

test('P1 父仓 + 子目录工作区：token/脚本/换券规则按仓根锚定，父仓 git add -A 暂存区不含凭据', async () => {
  const { root, parent, ws } = makeParentSubdir()
  try {
    const token = await materializeTakeoverToken(FAKE_TOKEN, ws, { baseUrl: 'https://fake.example' })
    assert.equal(token.status, 'ok', token.reason)
    assert.equal(token.git_ignore.is_git, true, '子目录工作区必须被识别为 git 工作树')
    assert.equal(token.git_ignore.excluded, true, 'token 必须已确认排除')
    assert.equal(token.git_ignore.rule, '/issues/66/.grape-takeover-token', '规则必须按父仓仓根锚定')
    assert.equal(token.git_ignore.exclude_path, join(parent, '.git', 'info', 'exclude'), 'exclude 必须是父仓 .git/info/exclude')

    const scripts = await materializeTakeoverScripts([{ filename: 'report.sh', content: 'echo fake\n' }], ws)
    assert.equal(scripts.status, 'ok', scripts.reason)
    assert.equal(scripts.git_ignore.is_git, true)
    assert.equal(scripts.git_ignore.excluded, true)
    assert.equal(scripts.git_ignore.rule, '/issues/66/.grape-takeover-scripts/')

    const cred = await runCred(
      { session_id: 'tkos_sub', owner: 'acme', repo: 'demo', workspace: ws },
      { apiModule: fakeApi(ws), now: () => NOW, platform: 'linux' },
    )
    assert.equal(cred.git_ignore.is_git, true)
    assert.equal(cred.git_ignore.excluded, true)
    assert.equal(cred.git_ignore.rule, '/issues/66/.grape/', 'askpass 规则必须锚定到子目录工作区')
    assert.ok(existsSync(askpassOf(ws)), '换券后 askpass 应落盘')

    // 验收以暂存区为准：git add -A 后凭据文件不得进入暂存区/补丁
    const { names, patch } = staged(parent)
    assert.ok(!names.includes(TAKEOVER_TOKEN_FILENAME), `.grape-takeover-token 不得进入暂存区：${names}`)
    assert.ok(!names.includes('.grape/git-askpass.sh'), `.grape/git-askpass.sh 不得进入暂存区：${names}`)
    assert.ok(!names.includes(`issues/66/${SCRIPTS_DIRNAME}`), '脚本目录不得进入暂存区')
    assert.doesNotMatch(patch, new RegExp(FAKE_TOKEN), 'git diff --cached 不得含 fake token 明文')
    assert.doesNotMatch(patch, new RegExp(FAKE_PASSWORD), 'git diff --cached 不得含 fake 口令明文')

    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: parent, encoding: 'utf8' })
    assert.doesNotMatch(status, /\.grape/, `待提交列表不得出现 .grape 产物：${status}`)
  } finally { drop(root) }
})

test('P2 两个并存的子目录工作区互不影响，重复调用保持幂等（不重复追加规则）', async () => {
  const { root, parent, ws } = makeParentSubdir()
  const ws67 = join(parent, 'issues', '67')
  try {
    mkdirSync(ws67, { recursive: true })
    const a = await materializeTakeoverToken(FAKE_TOKEN, ws)
    const b = await materializeTakeoverToken(FAKE_TOKEN, ws67)
    assert.equal(a.git_ignore.rule, '/issues/66/.grape-takeover-token')
    assert.equal(b.git_ignore.rule, '/issues/67/.grape-takeover-token')

    const again = await materializeTakeoverToken(FAKE_TOKEN, ws)
    assert.equal(again.git_ignore.excluded, true)
    const exclude = readFileSync(join(parent, '.git', 'info', 'exclude'), 'utf8')
    const count = (needle) => exclude.split('\n').filter((line) => line.trim() === needle).length
    assert.equal(count('/issues/66/.grape-takeover-token'), 1, '同一规则不得重复追加')
    assert.equal(count('/issues/67/.grape-takeover-token'), 1)
    assert.ok(exclude.includes('/issues/66/.grape-takeover-token'))
    assert.ok(exclude.includes('/issues/67/.grape-takeover-token'))
  } finally { drop(root) }
})

test('P2b 父仓根锚定旧规则不得被误判为覆盖子目录：仍追加子目录锚定规则', async () => {
  const { root, parent, ws } = makeParentSubdir()
  try {
    // 模拟历史：仓根工作区已写过根锚定规则（不能匹配 issues/66 下的同名文件）
    const excludePath = join(parent, '.git', 'info', 'exclude')
    writeFileSync(excludePath, '/.grape-takeover-token\n/.grape/\n')
    const r = await materializeTakeoverToken(FAKE_TOKEN, ws)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore.is_git, true)
    assert.equal(r.git_ignore.excluded, true, '根锚定旧规则不能当作子目录已排除')
    assert.equal(r.git_ignore.rule, '/issues/66/.grape-takeover-token')
    const exclude = readFileSync(excludePath, 'utf8')
    assert.ok(exclude.includes('/.grape-takeover-token'), '保留既有根规则')
    assert.ok(exclude.includes('/issues/66/.grape-takeover-token'), '必须追加子目录锚定规则')

    // 根目录规则仍可幂等命中（不重复追加）
    const tokenRoot = await materializeTakeoverToken(FAKE_TOKEN, parent)
    assert.equal(tokenRoot.git_ignore.excluded, true)
    assert.equal(tokenRoot.git_ignore.rule, '/.grape-takeover-token')
    const after = readFileSync(excludePath, 'utf8')
    assert.equal(after.split('\n').filter((line) => line.trim() === '/.grape-takeover-token').length, 1)
  } finally { drop(root) }
})

test('P3 工作区即仓根：规则仍是根锚定的 /.grape/ 且复核通过', async () => {
  const root = tmp()
  const parent = join(root, 'repo')
  mkdirSync(parent, { recursive: true })
  initRepo(parent)
  try {
    const cred = await runCred(
      { session_id: 'tkos_root', owner: 'acme', repo: 'demo', workspace: parent },
      { apiModule: fakeApi(parent), now: () => NOW, platform: 'linux' },
    )
    assert.equal(cred.git_ignore.is_git, true)
    assert.equal(cred.git_ignore.excluded, true)
    assert.equal(cred.git_ignore.rule, '/.grape/', '仓根工作区规则保持 /.grape/')
    assert.equal(cred.git_ignore.exclude_path, join(parent, '.git', 'info', 'exclude'))
    const ignored = spawnSync('git', ['check-ignore', '--no-index', '-q', '.grape/git-askpass.sh'], { cwd: parent })
    assert.equal(ignored.status, 0)
  } finally { drop(root) }
})

test('P4 非 git 独立目录：跳过 exclude 写入，渲染不宣称「无提交风险」', async () => {
  const cwd = tmp()
  try {
    const token = await materializeTakeoverToken(FAKE_TOKEN, cwd)
    assert.equal(token.status, 'ok')
    assert.equal(token.git_ignore.is_git, false)
    assert.equal(token.git_ignore.excluded, false)
    assert.ok(existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)), '非 git 目录 token 仍正常落盘')
    assert.ok(!existsSync(join(cwd, '.git')), '不得凭空创建 .git')

    const scripts = await materializeTakeoverScripts([{ filename: 'a.sh', content: 'echo a' }], cwd)
    assert.equal(scripts.status, 'ok')
    assert.equal(scripts.git_ignore?.is_git, false)

    const t = findTool('grape_git_credential')
    const cred = await runCred(
      { session_id: 'tkos_plain', owner: 'acme', repo: 'demo', workspace: cwd },
      { apiModule: fakeApi(cwd), now: () => NOW, platform: 'linux' },
    )
    const out = t.render(cred)
    assert.doesNotMatch(out, /无提交风险/, '渲染不得再宣称无提交风险')
    assert.match(out, /未探测到 git 工作树/, '渲染应如实披露探测判据')
    assert.match(out, /git rev-parse --show-toplevel/, '渲染应披露判据命令')
  } finally { drop(cwd) }
})

test('P5 单源：两调用点无自有 .git 判据/check-ignore，统一委托 src/git-ignore.mjs', () => {
  const modulePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'git-ignore.mjs')
  assert.ok(existsSync(modulePath), '必须新增共享实现 src/git-ignore.mjs')
  const mod = readFileSync(modulePath, 'utf8')
  assert.match(mod, /export function resolveWorkTree/, '共享实现必须导出工作树探测')
  assert.match(mod, /export function ensureIgnored/, '共享实现必须导出排除写入/复核')
  assert.match(mod, /--show-toplevel/, '判据必须是 git rev-parse --show-toplevel')
  assert.match(mod, /--git-path/, 'exclude 路径必须由 git rev-parse --git-path 求得')
  assert.match(mod, /check-ignore/, '必须保留 check-ignore 复核')

  const tools = readFileSync(join(dirname(modulePath), 'tools.mjs'), 'utf8')
  const toolsBody = functionBody(tools, 'ensureGrapeIgnored')
  assert.match(toolsBody, /ensureIgnored\(/, 'ensureGrapeIgnored 必须委托共享实现')
  assert.doesNotMatch(toolsBody, /existsSync\([^)]*\.git/, '调用点内不得再有自有 .git 存在性判据')
  assert.doesNotMatch(toolsBody, /check-ignore/, '调用点内不得再有自有 check-ignore 逻辑')

  const skill = readFileSync(join(dirname(modulePath), 'skill-materialize.mjs'), 'utf8')
  const skillBody = functionBody(skill, 'ensureLocalOnlyIgnored')
  assert.match(skillBody, /ensureIgnored\(/, 'ensureLocalOnlyIgnored 必须委托共享实现')
  assert.doesNotMatch(skillBody, /existsSync\([^)]*\.git/, '调用点内不得再有自有 .git 存在性判据')
  assert.doesNotMatch(skillBody, /check-ignore/, '调用点内不得再有自有 check-ignore 逻辑')

  assert.match(tools, /from '\.\/git-ignore\.mjs'/, 'tools.mjs 必须从共享模块导入')
  assert.match(skill, /from '\.\/git-ignore\.mjs'/, 'skill-materialize.mjs 必须从共享模块导入')
})

test('P7 strict 语义：伪 .git 时 token 拒绝落盘（MaterializeError 路径），脚本目录仅告警降级', async () => {
  const cwd = tmp()
  try {
    writeFileSync(join(cwd, '.git'), 'not a real git dir')
    const token = await materializeTakeoverToken(FAKE_TOKEN, cwd)
    assert.equal(token.status, 'failed', 'strict=true 无法确认排除必须拒绝落盘 token')
    assert.match(token.reason, /git|排除|rev-parse/i, token.reason)
    assert.ok(!existsSync(join(cwd, TAKEOVER_TOKEN_FILENAME)), '拒绝时不得写出凭据文件')

    const scripts = await materializeTakeoverScripts([{ filename: 'ok.sh', content: 'echo ok' }], cwd)
    assert.equal(scripts.status, 'ok', '脚本目录不带凭据，strict=false 失败只降级为告警')
    assert.equal(scripts.git_ignore?.excluded, false)
    assert.match(String(scripts.git_ignore?.warning || ''), /git|排除|rev-parse/i, '降级必须留下可读告警')
  } finally { drop(cwd) }
})

test('P6 linked worktree：.git 是文件时 exclude 路径仍由 git 解析，子目录规则可复核', async () => {
  const { root, parent } = makeParentSubdir()
  const wt = join(root, 'wt')
  try {
    execFileSync('git', ['worktree', 'add', '-q', '--detach', wt, 'HEAD'], { cwd: parent })
    const sub = join(wt, 'pkg')
    mkdirSync(sub, { recursive: true })
    const r = await materializeTakeoverToken(FAKE_TOKEN, sub)
    assert.equal(r.status, 'ok', r.reason)
    assert.equal(r.git_ignore.is_git, true)
    assert.equal(r.git_ignore.excluded, true)
    assert.equal(r.git_ignore.rule, '/pkg/.grape-takeover-token')
    assert.equal(r.git_ignore.exclude_path, join(parent, '.git', 'info', 'exclude'), 'worktree 的 exclude 解析到父仓 git 目录')
    const ignored = spawnSync('git', ['check-ignore', '--no-index', '-q', 'pkg/.grape-takeover-token'], { cwd: wt })
    assert.equal(ignored.status, 0, 'worktree 内目标路径必须被排除')
    const rel = relative(wt, sub)
    assert.equal(rel, 'pkg')
  } finally { drop(root) }
})