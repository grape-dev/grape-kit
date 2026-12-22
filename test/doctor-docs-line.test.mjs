import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/* ── Issue #63：帮助输出末尾新增仓库主页文档链接行 ──
 * 帮助文本是 CLI 对外契约面（Spec 三项验收），所以断言只走真实进程调用（spawn），
 * 不测内部函数：用户看到什么就断言什么，实现重构不影响用例语义。
 * AC2「除新增行外其他输出行逐字不变」用一份改动前的逐行快照锁死（HELP_BODY），
 * 顺序与文案任何一处漂移都会变红。 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENTRY = join(ROOT, 'grape-kit.mjs')
const DOC_LINE = 'Documentation: https://gitcode.com/grape-dev/grape-kit'

/** 帮助本体逐行快照（5 行用法 + 10 个 --target 行；Issue #84 增 `--takeover` 用法行），仅用于「其余行不变」的锁定 */
const HELP_BODY = [
  '用法: node setup.mjs install|uninstall|doctor [--target opencode|workbuddy|codearts|officeace|dsh|codex|openclaw|hermes|atomcode|trae] [--probe] [--takeover]',
  '      node setup.mjs uninstall [--target <宿主>] [--clean-global] [--dry-run]   同时清理 ~/.grape 凭据与使用痕迹（--dry-run 先预览）',
  '      node setup.mjs auth init --token <grape_...> [--base-url <url>]   凭据唯一写入入口（文件通道 + env 指引）',
  '      node setup.mjs doctor --takeover                                   接管前自检（git PATH / credential helper / token / 会话凭据 / 环境 / 权限）',
  '      node setup.mjs intro                   重看安装后能力地图（与宿主无关，随时可用）',
  '  --target opencode   opencode',
  '  --target workbuddy  workbuddy（WorkBuddy）',
  '  --target codearts   codearts（华为云码道 CodeArts Agent）',
  '  --target officeace  officeace（果办OfficeAce）',
  '  --target dsh        dsh（DeepSeek Harness）',
  '  --target codex      codex（OpenAI Codex CLI）',
  '  --target openclaw   openclaw',
  '  --target hermes     hermes',
  '  --target atomcode   atomcode',
  '  --target trae       trae（Trae IDE）',
]

const homes = []
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })

/** 隔离 HOME/凭据/更新检查：用例只读帮助文本，不得受本机已装宿主或网络状态影响 */
function run(args) {
  const h = mkdtempSync(join(tmpdir(), 'grape-kit-docs-line-'))
  homes.push(h)
  return spawnSync(process.execPath, [ENTRY, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: h,
      GRAPE_HOME: '',
      GRAPE_AUTH_FILE: '',
      GRAPE_API_TOKEN: '',
      GRAPE_BASE_URL: '',
      GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
    },
    timeout: 30_000,
  })
}

const lines = (out) => out.replace(/\n+$/, '').split('\n')

test('AC1 · doctor --help 输出末尾为仓库主页文档链接行', () => {
  const r = run(['doctor', '--help'])
  assert.equal(r.status, 0, `doctor --help 应 exit 0：${r.stderr}`)
  assert.equal(lines(r.stdout).at(-1), DOC_LINE, `末行应为 ${DOC_LINE}，实际输出：\n${r.stdout}`)
})

test('AC2 · doctor --help 除新增文档行外逐字不变（行序与文案锁定）', () => {
  const r = run(['doctor', '--help'])
  assert.equal(r.status, 0, r.stderr)
  const body = lines(r.stdout).slice(0, -1)
  assert.deepEqual(body, HELP_BODY, `帮助本体不得随文档行改动而漂移，实际输出：\n${r.stdout}`)
})

test('AC1 · 帮助面单一实现：help / --help / -h 末行同一文档链接行', () => {
  for (const args of [['help'], ['--help'], ['-h']]) {
    const r = run(args)
    assert.equal(r.status, 0, `${args.join(' ')} 应 exit 0：${r.stderr}`)
    assert.equal(lines(r.stdout).at(-1), DOC_LINE, `${args.join(' ')} 末行应为文档链接行，实际输出：\n${r.stdout}`)
  }
})

test('doctor --help 是帮助面：不得执行 doctor 自检（无 [ok]/[!!] 检查行）', () => {
  const r = run(['doctor', '--help'])
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /^\s*\[(ok|!!|--)\] /m, `doctor --help 不得跑自检，实际输出：\n${r.stdout}`)
})