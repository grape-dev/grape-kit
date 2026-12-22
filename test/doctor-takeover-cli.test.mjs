/**
 * Issue #84 · 接管前自检的工具面 / CLI 面契约（红测试先行）
 *
 * seam（公开接口）：
 *   - MCP 工具 `grape_takeover_doctor`（只读、零网络）与其 render；
 *   - `grape_takeover_start` 回执并入预检摘要（不阻断接管）；
 *   - 安装器 `doctor --takeover` 的三态输出与退出码（fail→1，其余→0）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TOOL_NAMES, findTool } from '../src/tools.mjs'
import { api } from '../src/api.mjs'
import { resetCapabilitiesCache } from '../src/capabilities.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const tmp = () => mkdtempSync(join(tmpdir(), 'grape-dtc-'))
const drop = (p) => rmSync(p, { recursive: true, force: true })

/** 干净 env：剥掉宿主运行时的 GRAPE_* 注入，避免用例受真实会话影响 */
const cleanEnv = (patch = {}) => {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRAPE_')) env[k] = v
  return { ...env, ...patch }
}

const writeToken = (dir, token = 'tko_cliToken123456') => {
  const p = join(dir, '.grape-takeover-token')
  writeFileSync(p, JSON.stringify({ token, base_url: 'https://www.grapedev.cn' }), { mode: 0o600 })
  try { chmodSync(p, 0o600) } catch { /* win32 */ }
  return p
}

const runCli = (args, env, cwd = ROOT) => spawnSync(process.execPath, [join(ROOT, 'grape-kit.mjs'), ...args], {
  encoding: 'utf8', timeout: 60_000, env, cwd,
})

/* ── 工具面 ─────────────────────────────────────────────── */

test('D1 新只读工具 grape_takeover_doctor 已注册：本地检查、零网络、render 给修复命令', async () => {
  assert.ok(TOOL_NAMES.has('grape_takeover_doctor'), '工具面应含 grape_takeover_doctor')
  const tool = findTool('grape_takeover_doctor')
  assert.ok(tool && typeof tool.native === 'function', '应为 native 本地执行工具')
  assert.equal(tool.buildArgs, undefined, '不得走 CLI 通道')
  assert.equal(tool.run, undefined, '不得是多步 CLI 工具')

  const cwd = tmp()
  const saved = { ...process.env }
  const oldRequest = api.request
  let calls = 0
  api.request = async () => { calls += 1; return {} }
  try {
    const tokenPath = writeToken(cwd)
    process.env.GRAPE_SESSION_TOKEN = 'tko_cliToken123456'
    process.env.GRAPE_AUTH_FILE = tokenPath
    const json = await tool.native({ workspace: cwd })
    assert.equal(json.checks.length, 6)
    assert.equal(calls, 0, '预检默认零网络，不得调用 API')
    const out = tool.render(json)
    assert.match(out, /接管前自检/)
    assert.match(out, /\| 检查 \| 状态 \| 详情 \| 修复 \|/)
    assert.match(out, /下一步/)
  } finally {
    api.request = oldRequest
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) process.env[k] = v
    drop(cwd)
  }
})

test('D2 takeover_start 回执并入预检摘要（物化后重算：预检不阻断接管，且不自证矛盾）', async () => {
  resetCapabilitiesCache()
  const cwd = tmp()
  const saved = { ...process.env }
  const oldHealth = api.health
  const oldStart = api.takeoverStart
  api.health = async () => ({ reachable: true, version: '2.0.0', capabilities: ['skills.multi'] })
  api.takeoverStart = async () => ({
    takeover_id: 'sess-1',
    bundle: { env: { GRAPE_SESSION_TOKEN: 'tko_bundleToken12345' }, workspace: { cwd_hint: cwd } },
  })
  try {
    delete process.env.GRAPE_SESSION_TOKEN
    delete process.env.GRAPE_AUTH_FILE
    const tool = findTool('grape_takeover_start')
    const json = await tool.native({ owner: 'grape-dev', repo: 'grape-kit', number: 84, workspace: cwd })
    assert.ok(json.takeoverDoctor, '回执必须并入接管前自检摘要')
    assert.equal(json.takeoverDoctor.checks.length, 6)
    // P2：预检必须在凭据/脚本物化之后重算——回执既写「凭据已落盘」又显示「凭据缺失」即自证矛盾
    const sc = json.takeoverDoctor.checks.find((c) => c.id === 'session-credential')
    assert.equal(sc.status, 'ok', `物化后会话凭据应命中（实际 ${sc.status}: ${sc.detail}）`)
    assert.equal(json.takeoverDoctor.summary.fail, 0, '物化完成后预检不应再有 fail')
    const out = tool.render(json)
    assert.match(out, /接管前自检摘要/)
    assert.match(out, /不阻断接管/)
  } finally {
    api.health = oldHealth
    api.takeoverStart = oldStart
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) process.env[k] = v
    drop(cwd)
  }
})

/* ── 安装器 CLI ─────────────────────────────────────────── */

test('D3 doctor --takeover：全新环境（无 env / 无 token 文件）→ session-credential unknown，退出码 0', () => {
  const home = tmp()
  try {
    const r = runCli(['doctor', '--takeover'], cleanEnv({ HOME: home, GRAPE_HOME: home, GRAPE_KIT_PLATFORM: 'linux' }))
    assert.equal(r.status, 0, `未开始接管不得判 FAIL（stdout: ${r.stdout}；stderr: ${r.stderr}）`)
    assert.match(r.stdout, /接管前自检/)
    assert.match(r.stdout, /session-credential/)
    assert.match(r.stdout, /takeover_start/, 'unknown 项必须给「先 takeover_start」的下一步')
    assert.doesNotMatch(r.stdout, /\[!!\] session-credential/, '未绑定接管不得判 FAIL')
    assert.doesNotMatch(r.stdout, /opencode mcp\.grape 条目/, '--takeover 不得混入宿主装配检查')
  } finally { drop(home) }
})

test('D3b doctor --takeover：接管 token 文件里是用户级凭据 → session-credential [!!]，退出码 1', () => {
  const home = tmp()
  const ws = tmp()
  try {
    const p = join(ws, '.grape-takeover-token')
    writeFileSync(p, JSON.stringify({ token: 'grape_userLevelKey1', base_url: 'https://www.grapedev.cn' }), { mode: 0o600 })
    try { chmodSync(p, 0o600) } catch { /* win32 */ }
    const r = runCli(['doctor', '--takeover'], cleanEnv({
      HOME: home, GRAPE_HOME: home, GRAPE_KIT_PLATFORM: 'linux', GRAPE_AUTH_FILE: p,
    }), ws)
    assert.equal(r.status, 1, `身份错配必须 exit 1（stdout: ${r.stdout}）`)
    assert.match(r.stdout, /\[!!\] session-credential/)
    assert.match(r.stdout, /tko_/)
  } finally { drop(home); drop(ws) }
})

test('D4 doctor --takeover：会话凭据 + JSON auth 文件齐备 → [ok] 且退出码 0', () => {
  const home = tmp()
  const ws = tmp()
  try {
    const p = writeToken(ws)
    const r = runCli(['doctor', '--takeover'], cleanEnv({
      HOME: home, GRAPE_HOME: home, GRAPE_KIT_PLATFORM: 'linux',
      GRAPE_SESSION_TOKEN: 'tko_cliToken123456', GRAPE_AUTH_FILE: p,
    }), ws)
    assert.equal(r.status, 0, `全绿应 exit 0（stdout: ${r.stdout}；stderr: ${r.stderr}）`)
    assert.match(r.stdout, /\[ok\] session-credential/)
    assert.match(r.stdout, /\[ok\] token-file/)
  } finally { drop(home); drop(ws) }
})

test('D5 doctor --takeover：auth 文件不是合法 JSON auth → 退出码 1，修复命令点名 JSON/token', () => {
  const home = tmp()
  const ws = tmp()
  try {
    const p = join(ws, '.grape-takeover-token')
    writeFileSync(p, '{broken', { mode: 0o600 })
    const r = runCli(['doctor', '--takeover'], cleanEnv({
      HOME: home, GRAPE_HOME: home, GRAPE_KIT_PLATFORM: 'linux',
      GRAPE_SESSION_TOKEN: 'tko_cliToken123456', GRAPE_AUTH_FILE: p,
    }), ws)
    assert.equal(r.status, 1)
    assert.match(r.stdout, /token-file/)
    assert.match(r.stdout, /JSON|token/)
  } finally { drop(home); drop(ws) }
})

test('D6 帮助面列出 --takeover（帮助查询不执行检查）', () => {
  const home = tmp()
  try {
    const r = runCli(['doctor', '--help'], cleanEnv({ HOME: home, GRAPE_HOME: home }))
    assert.equal(r.status, 0)
    assert.match(r.stdout, /--takeover/)
    assert.doesNotMatch(r.stdout, /工作区:|session-credential/, '--help 只打印帮助，不跑检查')
  } finally { drop(home) }
})