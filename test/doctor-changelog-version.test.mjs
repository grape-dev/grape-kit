import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/* Issue #62：「CHANGELOG 版本节」检查的 CLI 层三态回归（seam = 公开入口
 * `node <dir>/grape-kit.mjs doctor [--target opencode]` 的用户可见输出，不测内部 helper）。
 *
 * 收敛记录（rebase 到 8acf374 时）：该检查的实现已由 Issue #61 落地——`src/changelog-check.mjs` 纯函数
 * （解析 / 三态判定）+ `grape-kit.mjs` 的 changelogCheck()（两处只读 I/O）接入 baseChecks/baseChecksWithCli。
 * 本单不新增第二份实现：同名检查接入两次会让 doctor 输出两行「CHANGELOG 版本节」，且两份解析口径各自漂移。
 * 故本文件承担 #61 单测未覆盖的一层——**渲染面**：判定值经 printChecks 的三态前缀落到 [ok] / [--] / [!!]
 * 的端到端断言，含裸 doctor 与 --target 两种入口。断言文案对齐 #61 实现；实现文案演进时随发版更新本文件。
 *
 * doctor 从模块目录（HERE）读 package.json / CHANGELOG.md——用例把 grape-kit.mjs + src/ + 账本复制到
 * 临时目录后起子进程，不改仓内真实文件；env 置 GRAPE_KIT_SKIP_UPDATE_CHECK=1 保持零网络、可离线复跑。
 * 渲染契约（printChecks）：ok（→[ok]；note（/warn（→[--]；无前缀→[!!]。补账提示必须落在 [--]，
 * 不许渲染成 [!!]——否则「没有 [!!] 即就绪」的安装引导约定会被误报的补账提示破坏。 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LABEL = 'CHANGELOG 版本节'

const dirs = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

/** doctor 隔离子进程：HOME/GRAPE_HOME 指向临时目录（win32 上 HOME 不影响 homedir 的场景由 GRAPE_HOME 兜底），
 *  关闭 registry 版本查询保持零网络。 */
function run(kitPath, args, homeDir, extraEnv = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [kitPath, ...args], {
      cwd: homeDir,
      env: {
        ...process.env,
        HOME: homeDir,
        GRAPE_HOME: join(homeDir, '.grape'),
        GRAPE_AUTH_FILE: join(homeDir, 'auth.json'),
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
        GRAPE_KIT_CHANGELOG_FILE: '',
        GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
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

/** 模块目录 fixture：grape-kit.mjs + src/ + 指定版本 package.json + 指定内容 CHANGELOG.md（null = 不写文件）。 */
function fixture(pkgVersion, changelogBody) {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-doctor-cv-'))
  dirs.push(dir)
  cpSync(join(ROOT, 'grape-kit.mjs'), join(dir, 'grape-kit.mjs'))
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@grape-dev/grape-kit', version: pkgVersion }, null, 2))
  if (changelogBody !== null) writeFileSync(join(dir, 'CHANGELOG.md'), changelogBody)
  return dir
}

const md = (body) => `# Changelog\n\n${body}`
const section = (v, d) => `## ${v} (${d})\n\n### Added\n\n- fixture 条目\n`

const doctorLine = (r) => String(r.stdout).split('\n').find((l) => l.includes(LABEL)) || ''

test('① 一致（CHANGELOG 0.5.3 / package 0.5.3）→ [ok]，裸 doctor 与 --target 两种入口都出现该行', async () => {
  const dir = fixture('0.5.3', md(section('0.5.3', '2026-12-09') + section('0.5.2', '2026-11-25')))
  const line = /\[ok\] CHANGELOG 版本节: ok（CHANGELOG 与 package\.json 均为 0\.5\.3）/
  for (const args of [['doctor', '--target', 'opencode'], ['doctor']]) {
    const r = await run(join(dir, 'grape-kit.mjs'), args, dir)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, line, `入口 ${args.join(' ')} 应出现一致态检查行`)
  }
})

test('② CHANGELOG 落后（0.5.2 节 / package 0.5.3）→ [--] 补账提示，不得渲染成 [!!]', async () => {
  const dir = fixture('0.5.3', md(section('0.5.2', '2026-11-25')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: warn（CHANGELOG 最新版本节 0\.5\.2，package\.json 0\.5\.3；发版前需补账）/)
  assert.ok(!doctorLine(r).includes('[!!]'), `补账档不得渲染成 [!!]：${doctorLine(r)}`)
})

test('③ 无版本节（仅 ## Unreleased）→ [--] 缺失补账（Unreleased 不算版本节）', async () => {
  const dir = fixture('0.5.3', md('## Unreleased\n\n（fixture：仅 Unreleased，无任何版本节）\n'))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: warn（CHANGELOG 最新版本节 缺失，package\.json 0\.5\.3；发版前需补账）/)
  assert.ok(!doctorLine(r).includes('[!!]'), `缺版本节不得渲染成 [!!]：${doctorLine(r)}`)
})

test('④ CHANGELOG.md 缺失 → [--]（降级 warn，不崩、不 [!!]）', async () => {
  const dir = fixture('0.5.3', null)
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: warn（CHANGELOG 最新版本节 缺失，package\.json 0\.5\.3；发版前需补账）/)
})

test('⑤ package.json 落后（CHANGELOG 0.5.4 / package 0.5.3）→ [!!] 账先于包', async () => {
  const dir = fixture('0.5.3', md(section('0.5.4', '2026-12-11')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[!!\] CHANGELOG 版本节: fail（package\.json 0\.5\.3 落后于 CHANGELOG 0\.5\.4；账先于包纪律被破坏，请先补 package\.json version）/)
})

test('⑥ 预发布号（0.5.3-next.2 节 / package 0.5.3）→ [--]（compareVersions 语义 0.5.3-next.2 < 0.5.3，字符串比较会误判 [!!]）', async () => {
  const dir = fixture('0.5.3', md(section('0.5.3-next.2', '2026-12-08')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: warn（CHANGELOG 最新版本节 0\.5\.3-next\.2，package\.json 0\.5\.3；发版前需补账）/)
  assert.ok(!doctorLine(r).includes('[!!]'), `自造比较器会把 0.5.3-next.2 判成大于 0.5.3 触发 [!!]：${doctorLine(r)}`)
})

test('⑦ 版本节头非 semver（## 0.5）→ 不算版本节，落 [--] 且不误报 [!!]', async () => {
  const dir = fixture('0.5.3', md(section('0.5', '2026-11-01')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.ok(doctorLine(r).includes('[--]'), `非 semver 节头应落 [--] 信息行：${doctorLine(r)}`)
  assert.ok(!doctorLine(r).includes('[!!]'), `非 semver 节头不得渲染成 [!!]：${doctorLine(r)}`)
})