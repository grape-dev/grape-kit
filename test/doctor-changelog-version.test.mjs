import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/* Issue #62：doctor 新增 CHANGELOG 版本节一致性检查项（三态：一致 ok / 账落后 warn / 账先于包 fail）。
 * Seam = CLI 公开入口 `node <dir>/grape-kit.mjs doctor [--target opencode]` 的用户可见输出，
 * 不测内部 helper（断言面对齐 test/doctor-probe.test.mjs）。
 * doctor 从模块目录（HERE）读 package.json / CHANGELOG.md——用例把 grape-kit.mjs + src/ + 账本
 * 复制到临时目录后起子进程，不改仓内真实文件；env 置 GRAPE_KIT_SKIP_UPDATE_CHECK=1 保持零网络、可离线复跑。
 * 渲染契约（printChecks）：ok（→[ok]；note（→[--]；无前缀→[!!]。warn 档必须写 note（ 前缀——
 * 写成 warn（ 会被渲染成 [!!]，把补账提示误报成必须修复的失败项。 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LABEL = 'CHANGELOG 版本节'
/** 实现前基线（dev tip，本 PR 的 merge-base）：用例⑦ 既有行比对锚点；既有检查行文案演进时随发版更新此 sha。
 *  该对象只在完整历史的克隆里可达——CI 用 actions/checkout 的 fetch-depth: 0 保证它被拉下来（见 .github/workflows/ci.yml）。 */
const BASELINE_SHA = 'db234d162b62ab3a648a0964ede85515a0e38f39'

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

/** 模块目录 fixture：grape-kit.mjs + src/ + 指定版本 package.json + 指定内容 CHANGELOG.md（null = 不写文件）。
 *  kitSource 允许换成实现前基线版 grape-kit.mjs（用例⑦ 的对照组）。 */
function fixture(pkgVersion, changelogBody, { kitSource = join(ROOT, 'grape-kit.mjs') } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-doctor-cv-'))
  dirs.push(dir)
  cpSync(kitSource, join(dir, 'grape-kit.mjs'))
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@grape-dev/grape-kit', version: pkgVersion }, null, 2))
  if (changelogBody !== null) writeFileSync(join(dir, 'CHANGELOG.md'), changelogBody)
  return dir
}

/** 实现前基线版 grape-kit.mjs（用例⑦ 的对照组），从锚点提交读取；锚点对象不可达时返回 null。
 *  浅克隆（如 actions/checkout 默认 fetch-depth=1）下锚点提交不在本地对象库，`git show` 会报
 *  「exists on disk, but not in <sha>」——这是环境缺失而非行为回归，调用方据此显式 skip 并注明；
 *  对象可达却读不出文件则照实抛错，不降级成 skip。 */
function baselineKitSource() {
  try {
    execFileSync('git', ['-C', ROOT, 'cat-file', '-e', BASELINE_SHA], { stdio: 'ignore' })
  } catch {
    return null
  }
  return execFileSync('git', ['-C', ROOT, 'show', `${BASELINE_SHA}:grape-kit.mjs`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

const md = (body) => `# Changelog\n\n${body}`
const section = (v, d) => `## ${v} (${d})\n\n### Added\n\n- fixture 条目\n`

const doctorLine = (r) => String(r.stdout).split('\n').find((l) => l.includes(LABEL)) || ''

test('① 一致（CHANGELOG 0.5.3 / package 0.5.3）→ [ok]，doctor --target 与裸 doctor 两种入口都出现该行', async () => {
  const dir = fixture('0.5.3', md(section('0.5.3', '2026-12-09') + section('0.5.2', '2026-11-25')))
  const line = /\[ok\] CHANGELOG 版本节: ok（CHANGELOG 最新版本节 0\.5\.3 与 package\.json 0\.5\.3 一致）/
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
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: note（CHANGELOG 最新版本节 0\.5\.2 落后于 package\.json 0\.5\.3；发版前需补账）/)
  assert.ok(!doctorLine(r).includes('[!!]'), `warn 档不得渲染成 [!!]：${doctorLine(r)}`)
})

test('③ 无版本节（仅 ## Unreleased）→ [--] 缺失补账（Unreleased 不算版本节）', async () => {
  const dir = fixture('0.5.3', md('## Unreleased\n\n（fixture：仅 Unreleased，无任何版本节）\n'))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: note（CHANGELOG 最新版本节 缺失 落后于 package\.json 0\.5\.3；发版前需补账）/)
})

test('④ CHANGELOG.md 缺失 → [--]（降级 warn，不崩、不 [!!]）', async () => {
  const dir = fixture('0.5.3', null)
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: note（CHANGELOG 最新版本节 缺失 落后于 package\.json 0\.5\.3；发版前需补账）/)
})

test('⑤ package.json 落后（CHANGELOG 0.5.4 / package 0.5.3）→ [!!] 账先于包', async () => {
  const dir = fixture('0.5.3', md(section('0.5.4', '2026-12-11')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[!!\] CHANGELOG 版本节: package\.json 0\.5\.3 落后于 CHANGELOG 0\.5\.4：账先于包，需先发版或回退该 CHANGELOG 节/)
})

test('⑥ 预发布号（0.5.3-next.2 节 / package 0.5.3）→ [--]（compareVersions 语义 0.5.3-next.2 < 0.5.3，字符串比较会误判 [!!]）', async () => {
  const dir = fixture('0.5.3', md(section('0.5.3-next.2', '2026-12-08')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: note（CHANGELOG 最新版本节 0\.5\.3-next\.2 落后于 package\.json 0\.5\.3；发版前需补账）/)
  assert.ok(!doctorLine(r).includes('[!!]'), `自造比较器会把 0.5.3-next.2 判成大于 0.5.3 触发 [!!]：${doctorLine(r)}`)
})

test('⑦ 既有检查行逐行不变：实现版剔除新增行后，与实现前基线（' + BASELINE_SHA.slice(0, 7) + '）输出完全相等', async (t) => {
  const baselineSource = baselineKitSource()
  if (baselineSource === null) {
    return t.skip(`基线对象 ${BASELINE_SHA.slice(0, 7)}:grape-kit.mjs 不在本地对象库（浅克隆；CI 已配 fetch-depth: 0，本地可 git fetch --unshallow 后复跑）——既有行逐行比对未执行`)
  }
  const changelog = md(section('0.5.3', '2026-12-09'))
  const patchedDir = fixture('0.5.3', changelog)
  const baselineKit = join(patchedDir, 'baseline-grape-kit.mjs')
  writeFileSync(baselineKit, baselineSource)
  const baselineDir = fixture('0.5.3', changelog, { kitSource: baselineKit })
  const patched = await run(join(patchedDir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], patchedDir)
  const baseline = await run(join(baselineDir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], baselineDir)
  assert.equal(patched.status, 0, patched.stderr)
  assert.equal(baseline.status, 0, baseline.stderr)
  // 输出含各自的临时目录路径（authFile / opencode.json 等）：归一化为占位符后逐行比对文案
  const norm = (s, d) => String(s).split('\n').map((l) => l.split(d).join('<DIR>'))
  const kept = norm(patched.stdout, patchedDir).filter((l) => !l.includes(LABEL))
  assert.deepEqual(kept, norm(baseline.stdout, baselineDir), '剔除新增行后，既有行的顺序与文案必须与实现前基线完全一致')
  assert.ok(String(patched.stdout).includes(LABEL), '实现版应出现新增检查行')
  assert.ok(!String(baseline.stdout).includes(LABEL), '基线版不应出现新增检查行（锚点 sha 校验）')
})

test('⑧ 版本节非 semver（0.5）→ [--] 不可判（compareVersions 返回 null，不做一致性判定）', async () => {
  const dir = fixture('0.5.3', md(section('0.5', '2026-11-01')))
  const r = await run(join(dir, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[--\] CHANGELOG 版本节: note（CHANGELOG 0\.5 \/ package\.json 0\.5\.3 无法按 semver 解析，未做一致性判定）/)
})

test('⑨ 仓内真实状态实测 [ok]（package.json 与 CHANGELOG 首个版本节一致，只读、零网络）', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grape-kit-doctor-cv-home-'))
  dirs.push(home)
  const r = await run(join(ROOT, 'grape-kit.mjs'), ['doctor', '--target', 'opencode'], home)
  assert.equal(r.status, 0, r.stderr)
  const m = /\[ok\] CHANGELOG 版本节: ok（CHANGELOG 最新版本节 (\S+) 与 package\.json (\S+) 一致）/.exec(String(r.stdout))
  assert.ok(m, `仓内真实状态应为一致态 [ok]：${doctorLine(r)}`)
  assert.equal(m[1], m[2], 'CHANGELOG 首个版本节与 package.json version 应为同一版本号')
})
