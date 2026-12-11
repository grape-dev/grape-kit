import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseLatestVersionSection, compareVersions, changelogVersionCheck } from '../src/changelog-check.mjs'

/* Issue #61：doctor 新增「CHANGELOG 版本节」与 package.json version 的一致性检查。
 * Seam 1 = 纯函数（解析 / 比较 / 三态文案，无 I/O），Seam 2 = CLI 公开入口 `doctor [--target <宿主>]`
 * 的用户可见输出。三态：一致 ok；CHANGELOG 缺版本节或落后 warn（发版前补账）；
 * package.json 落后 CHANGELOG fail（账先于包）。warn 渲染成 [--]，不破坏「没有 [!!] 即就绪」。 */

const SETUP = new URL('../grape-kit.mjs', import.meta.url).pathname
const LABEL = 'CHANGELOG 版本节'

const homes = []
function home() {
  const h = mkdtempSync(join(tmpdir(), 'grape-kit-changelog-'))
  homes.push(h)
  return h
}
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true })
})

/** 隔离 HOME / 凭据通道（同 test/doctor-probe.test.mjs 口径）：doctor 不得读到宿主真实凭据或配置 */
function run(args, h, extraEnv = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SETUP, ...args], {
      cwd: h,
      env: {
        ...process.env,
        ...extraEnv,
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

const lineFor = (out, label) => String(out).split('\n').find((l) => l.includes(`${label}:`)) || ''

/* ---------- Seam 1：纯函数 ---------- */

test('parseLatestVersionSection：取文件首个版本节，跳过 Unreleased 与围栏代码块', () => {
  const md = [
    '# Changelog',
    '',
    '## Unreleased',
    '',
    '### Added',
    '',
    '- 未发布条目',
    '',
    '```markdown',
    '## 9.9.9 (2099-01-01)',
    '```',
    '',
    '## 0.6.0 (2026-12-20)',
    '',
    '- 已发布条目',
    '',
    '## 0.5.3 (2026-12-09)',
    '',
  ].join('\n')
  assert.equal(parseLatestVersionSection(md), '0.6.0')
})

test('parseLatestVersionSection：长围栏（四重反引号）内的三重反引号不算闭合，代码块内标题不计', () => {
  const md = [
    '## Unreleased',
    '',
    '````markdown',
    '```',
    '## 9.9.9 (2099-01-01)',
    '```',
    '````',
    '',
    '## 1.2.3 (2026-12-20)',
    '',
  ].join('\n')
  assert.equal(parseLatestVersionSection(md), '1.2.3')
})

test('parseLatestVersionSection：v 前缀 / 无日期 / prerelease 均可识别，无版本节返回 null', () => {
  assert.equal(parseLatestVersionSection('## v1.2.3\n'), '1.2.3')
  assert.equal(parseLatestVersionSection('## 1.2.3\n'), '1.2.3')
  assert.equal(parseLatestVersionSection('## 0.5.3-next.2 (2026-12-02)\n'), '0.5.3-next.2')
  assert.equal(parseLatestVersionSection('## Unreleased\n\n- 只有未发布条目\n'), null)
  assert.equal(parseLatestVersionSection(''), null)
  // 三级标题与行内提及不是版本节头
  assert.equal(parseLatestVersionSection('### 1.2.3\n\n见 1.2.3 节\n'), null)
})

test('compareVersions：数值比较（多位数不回退字典序）', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('0.5.3', '0.5.3'), 0)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
  assert.equal(compareVersions('0.5.2', '0.5.3'), -1)
})

test('compareVersions：prerelease 按 semver —— 有 prerelease < 无 prerelease，段序号按数值', () => {
  assert.equal(compareVersions('0.5.3-next.2', '0.5.3'), -1)
  assert.equal(compareVersions('0.5.3', '0.5.3-next.2'), 1)
  assert.equal(compareVersions('0.5.3-next.2', '0.5.3-next.10'), -1)
  assert.equal(compareVersions('0.5.3-next.2', '0.5.3-next.2'), 0)
  // 数字段 < 非数字段（semver 11.4.3）
  assert.equal(compareVersions('0.5.3-2', '0.5.3-next'), -1)
})

test('changelogVersionCheck：一致 → ok', () => {
  const r = changelogVersionCheck({ pkgVersion: '0.5.3', changelogText: '## 0.5.3 (2026-12-09)\n' })
  assert.equal(r.state, 'ok')
  assert.match(r.line, /^ok/)
  assert.match(r.line, /0\.5\.3/)
})

test('changelogVersionCheck：CHANGELOG 缺版本节 → warn（发版前需补账）', () => {
  const r = changelogVersionCheck({ pkgVersion: '0.5.3', changelogText: '## Unreleased\n\n- 待发\n' })
  assert.equal(r.state, 'warn')
  assert.match(r.line, /^warn/)
  assert.match(r.line, /补账/)
})

test('changelogVersionCheck：CHANGELOG 文件缺失按缺版本节处理（不抛错）', () => {
  const r = changelogVersionCheck({ pkgVersion: '0.5.3', changelogText: null })
  assert.equal(r.state, 'warn')
  assert.match(r.line, /^warn/)
})

test('changelogVersionCheck：CHANGELOG 落后 → warn', () => {
  const r = changelogVersionCheck({ pkgVersion: '0.5.4', changelogText: '## 0.5.3 (2026-12-09)\n' })
  assert.equal(r.state, 'warn')
  assert.match(r.line, /^warn/)
  assert.match(r.line, /0\.5\.3/)
  assert.match(r.line, /0\.5\.4/)
})

test('changelogVersionCheck：package.json 落后 CHANGELOG → fail（账先于包）', () => {
  const r = changelogVersionCheck({ pkgVersion: '0.5.3', changelogText: '## 0.6.0 (2026-12-20)\n' })
  assert.equal(r.state, 'fail')
  assert.match(r.line, /^fail/)
  assert.match(r.line, /账先于包/)
})

/* ---------- Seam 2：CLI 输出 ---------- */

for (const [name, args] of [['裸 doctor', ['doctor']], ['doctor --target opencode', ['doctor', '--target', 'opencode']]]) {
  test(`${name}：输出新增「${LABEL}」行且当前仓库基线为 [ok]，既有检查行不回退`, async () => {
    const h = home()
    const { status, stdout, stderr } = await run(args, h)
    assert.equal(status, 0, `${name} 应退出 0（stderr: ${stderr}）`)
    const line = lineFor(stdout, LABEL)
    assert.ok(line, `${name} 输出应含「${LABEL}」行；实际：\n${stdout}`)
    assert.match(line, /\[ok\]/, `${name} 当前仓 CHANGELOG 与 package.json 同版本，应为 [ok]；实际：${line}`)
    // 既有检查行仍在（不回退）：node / CLI / base_url / 版本更新
    for (const keep of ['node >= 20', 'grape CLI', 'GRAPE_BASE_URL', '版本更新']) {
      assert.ok(stdout.includes(keep), `${name} 输出应保留既有检查行「${keep}」`)
    }
  })
}
test('裸 doctor：CHANGELOG 文件真实缺失（I/O 失败）→ [--] 且退出 0，不崩溃', async () => {
  const h = home()
  const { status, stdout, stderr } = await run(['doctor'], h, { GRAPE_KIT_CHANGELOG_FILE: join(h, 'no-such-CHANGELOG.md') })
  assert.equal(status, 0, `CHANGELOG 缺失时 doctor 仍应退出 0（stderr: ${stderr}）`)
  const line = lineFor(stdout, LABEL)
  assert.ok(line, `输出应含「${LABEL}」行；实际：\n${stdout}`)
  assert.match(line, /\[--\]/, `CHANGELOG 缺失应为 [--] 信息行，不渲染成 [!!]；实际：${line}`)
  assert.match(line, /warn/)
})
