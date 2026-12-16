import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/* Issue #72：ESLint 最小 correctness 门禁。
 * Seam 1 = `npm run lint` 的脚本入口（package.json scripts.lint）与 flat config 规则集；
 * Seam 2 = CI 门禁顺序（npm test 前先 lint，Node 20/22 矩阵保留）；
 * Seam 3 = 文档口径（README 双语 / CONTRIBUTING / AGENTS / CHANGELOG Unreleased）。
 * 只断言 correctness 面：不得引入任何 style 规则或额外静态工具链。 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (f) => readFileSync(join(ROOT, f), 'utf8')
const pkg = () => JSON.parse(read('package.json'))

/** eslint 二进制（npm ci 后必然存在；缺失即意味着 lint 门禁不可执行） */
const ESLINT_BIN = join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js')

async function flatConfig() {
  assert.ok(existsSync(join(ROOT, 'eslint.config.mjs')), '仓库根应有 eslint.config.mjs（flat config）')
  const mod = await import('../eslint.config.mjs')
  const cfg = mod.default
  assert.ok(Array.isArray(cfg) && cfg.length > 0, 'flat config 应导出非空数组')
  return cfg
}

test('Issue #72 package.json：仅新增 lint 脚本与 ESLint devDependency，files[]/运行时依赖不变', () => {
  const p = pkg()
  assert.equal(p.scripts.lint, 'eslint .', 'npm run lint 应为 eslint .')
  assert.ok(p.scripts.test && p.scripts.smoke, 'lint 不得串入既有 test/smoke 脚本（失败归因解耦）')
  assert.doesNotMatch(p.scripts.test, /lint/, 'test 脚本不得串 lint（静态问题与行为失败分开归因）')
  const dev = p.devDependencies || {}
  const nonEslint = Object.keys(dev).filter((k) => !/^eslint(@|$)|^@eslint\//.test(k))
  assert.deepEqual(nonEslint, [], `devDependencies 只应新增 ESLint 及其官方插件，实际多出: ${nonEslint.join(', ')}`)
  assert.match(dev.eslint || '', /^\^?\d+\./, 'devDependencies 应含 eslint 版本')
  assert.deepEqual(Object.keys(p.dependencies || {}), ['@modelcontextprotocol/sdk'], '运行时依赖仍仅 MCP SDK')
  assert.deepEqual(
    p.files,
    ['src', 'skills', 'grape-kit-mcp.mjs', 'grape-kit.mjs', 'LICENSE', 'README.md', 'README.zh.md', 'CHANGELOG.md'],
    'files[] 发布白名单不得因 lint 配置扩大',
  )
  for (const banned of ['prettier', 'typescript', 'husky', 'lint-staged', '@commitlint']) {
    assert.ok(!Object.keys(dev).includes(banned), `不得引入 ${banned}（Out of Scope）`)
  }
})

test('Issue #72 eslint.config.mjs：correctness-only 规则集 + Node globals，零 style 规则', async () => {
  const cfg = await flatConfig()
  const forMjs = cfg.filter((c) => (Array.isArray(c.files) ? c.files : ['**/*.mjs']).some((g) => g.includes('.mjs')))
  assert.ok(forMjs.length > 0, 'config 应覆盖 .mjs 文件')

  const rules = Object.assign({}, ...forMjs.map((c) => c.rules || {}))
  for (const name of ['no-undef', 'no-unused-vars', 'no-unused-expressions', 'no-async-promise-executor', 'no-self-compare']) {
    assert.ok(name in rules, `应开启 ${name}`)
    assert.notEqual(rules[name], 'off', `${name} 不得关闭`)
    assert.notEqual(rules[name], 0, `${name} 不得关闭`)
  }
  const unused = Array.isArray(rules['no-unused-vars']) ? rules['no-unused-vars'] : []
  assert.equal(unused[1]?.argsIgnorePattern, '^_', 'no-unused-vars 应忽略以 _ 开头的参数')
  // correctness-only：style 类规则要么不出现，要么显式 off
  for (const style of ['quotes', 'semi', 'indent', 'comma-dangle', 'no-console', 'eqeqeq']) {
    const v = rules[style]
    assert.ok(v === undefined || v === 'off' || v === 0, `${style} 属 style/风格面，不得作为门禁开启`)
  }

  const globals = Object.assign({}, ...forMjs.map((c) => c.languageOptions?.globals || {}))
  for (const g of ['process', 'console', 'Buffer', 'setTimeout', 'URL']) {
    assert.ok(g in globals, `Node globals 应手写声明 ${g}（不新增 globals 依赖）`)
  }
})

test('Issue #72 lint 规则在真实源文件上生效（--print-config 解析结果，非仅配置文本）', () => {
  assert.ok(existsSync(ESLINT_BIN), 'eslint 应已安装（npm ci 后）')
  const r = spawnSync(process.execPath, [ESLINT_BIN, '--print-config', 'src/tools.mjs'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 0, `--print-config 应成功: ${r.stderr}`)
  const resolved = JSON.parse(r.stdout)
  const sev = (name) => {
    const rule = resolved.rules[name]
    if (rule === undefined) return -1
    const v = Array.isArray(rule) ? rule[0] : rule
    return v === 'error' ? 2 : v === 'warn' ? 1 : Number(v)
  }
  assert.equal(sev('no-undef'), 2, 'src/*.mjs 解析后 no-undef 应为 error')
  assert.equal(sev('no-unused-vars'), 2, 'src/*.mjs 解析后 no-unused-vars 应为 error')
  assert.equal(sev('no-unused-expressions'), 2, 'no-unused-expressions 应为 error')
  assert.equal(sev('no-async-promise-executor'), 2, 'no-async-promise-executor 应为 error')
  assert.equal(sev('no-self-compare'), 2, 'no-self-compare 应为 error')
  assert.equal(sev('quotes'), -1, 'quotes 不得进入门禁')
  const processGlobal = resolved.languageOptions?.globals?.process
  assert.ok(processGlobal !== undefined, '解析后的 Node globals 应含 process（否则 no-undef 误报）')
  assert.ok(processGlobal === false || processGlobal === 'readonly' || processGlobal === 'writable', 'process 应为只读全局')
})

test('Issue #72 lint 门禁可红：未定义符号与未使用变量都会被判失败', () => {
  assert.ok(existsSync(ESLINT_BIN), 'eslint 应已安装（npm ci 后）')
  const dir = mkdtempSync(join(ROOT, '.lint-gate-'))
  try {
    const file = join(dir, 'sample.mjs')
    writeFileSync(file, 'const unusedVar = 1\nnotDefinedAnywhere()\n')
    const r = spawnSync(process.execPath, [ESLINT_BIN, '--no-ignore', file], { cwd: ROOT, encoding: 'utf8' })
    assert.notEqual(r.status, 0, '含未定义符号与未使用变量的文件必须被判失败')
    assert.match(r.stdout, /no-undef/, '应报 no-undef')
    assert.match(r.stdout, /no-unused-vars/, '应报 no-unused-vars')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Issue #72 CI：npm test 前先跑 npm run lint，Node 20/22 矩阵保留', () => {
  const ci = read('.github/workflows/ci.yml')
  const lintAt = ci.indexOf('npm run lint')
  const testAt = ci.indexOf('npm test')
  assert.ok(lintAt >= 0, 'CI 应执行 npm run lint')
  assert.ok(testAt >= 0, 'CI 仍应执行 npm test')
  assert.ok(lintAt < testAt, 'lint 必须在 npm test 之前执行（先静态后行为）')
  assert.match(ci, /node-version:\s*\[20,\s*22\]/, 'Node 20/22 双矩阵必须保留')
  assert.match(ci, /npm ci/, 'CI 仍以 npm ci 安装（lockfile 同步）')
})

test('Issue #72 文档同步：README 双语 / CONTRIBUTING / AGENTS / CHANGELOG Unreleased 均含 lint 门禁口径', () => {
  for (const f of ['README.md', 'README.zh.md']) {
    assert.match(read(f), /npm run lint/, `${f} 开发与测试节应给出 npm run lint`)
  }
  const contributing = read('CONTRIBUTING.md')
  assert.match(contributing, /npm run lint/, 'CONTRIBUTING 首次准备/自测节应给出 npm run lint')
  assert.match(contributing, /lint/, 'CONTRIBUTING §4 CI 门禁应含 lint')
  assert.match(read('AGENTS.md'), /npm run lint/, 'AGENTS.md 提交前检查应含 npm run lint')

  const md = read('CHANGELOG.md')
  const at = md.search(/^## Unreleased$/m)
  assert.ok(at >= 0, 'CHANGELOG 应保留 Unreleased 段')
  const firstVersion = md.search(/^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(/m)
  const body = md.slice(at, firstVersion)
  assert.match(body, /ESLint|eslint/, 'CHANGELOG Unreleased 应记录 ESLint 门禁')
  assert.match(body, /lint/, 'CHANGELOG Unreleased 应写明 npm run lint 门禁')
})

test('Issue #72 存量清零：7 处粘贴残留不得回流', () => {
  const tools = read('src/tools.mjs')
  const importLine = tools.split('\n').find((l) => l.includes("from './api.mjs'")) || ''
  assert.ok(importLine, 'src/tools.mjs 应保留 api.mjs 导入')
  assert.doesNotMatch(importLine, /\bAUTH_USER\b/, 'src/tools.mjs 不得导入未使用的 AUTH_USER')

  const smoke = read('scripts/smoke.mjs')
  assert.doesNotMatch(smoke, /48 /, 'smoke 头注释不得残留旧工具数 48')
  assert.doesNotMatch(smoke, /\.\.\.\(process\.env\.GRAPE_API_TOKEN \? \{\} : \{\}\)/, 'smoke 双分支空对象 spread 应删除')
  assert.doesNotMatch(smoke, /delete proc\.env/, 'smoke 的 delete proc.env noop 应删除')
  assert.doesNotMatch(smoke, /pending\.get\(id\) && null/, 'smoke 的 pending.get(id) && null 空操作应删除')

  assert.doesNotMatch(read('CONTRIBUTING.md'), /0c1ec3f \(feat\(#31\)/, 'CONTRIBUTING 首次准备块不得混入 git log 整行')
  assert.doesNotMatch(read('.github/ISSUE_TEMPLATE/bug_report.md'), /0c1ec3f \(feat\(#31\)/, 'bug 模板自检清单不得混入 git log 整行')
})