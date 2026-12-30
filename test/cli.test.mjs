import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runGrape, cliConfigFromEnv, waitTask, GrapeCliError, TERMINAL_STATUSES } from '../src/cli.mjs'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const FAKE = new URL('../scripts/fake-grape.mjs', import.meta.url).pathname
const env = () => ({ ...process.env, GRAPE_CLI_BIN: process.execPath, GRAPE_MCP_TIMEOUT: '10000' })

function fakeBin(dir) {
  const p = join(dir, 'fake-grape')
  writeFileSync(p, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} "$@"\n`)
  chmodSync(p, 0o755)
  return p
}

test('runGrape 解析 --json-out 单行 JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-'))
  try {
    const { json } = await runGrape(['issues', 'list', '--owner', 'acme', '--repo', 'demo'], {
      bin: fakeBin(dir), env: env(),
    })
    assert.equal(json.length, 2)
    assert.equal(json[0].number, 23)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('runGrape 透传非零退出码与 stderr 末行', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-'))
  try {
    const bin = fakeBin(dir)
    // 注：POSIX 退出码会被截断为低 8 位（401 & 0xFF = 145，grape-cli 文档已知行为），
    // 壳层约定：code !== 0 即失败，HTTP 语义从 stderr 文本读取。
    await assert.rejects(
      runGrape(['issues', 'list', '--owner', 'x', '--repo', 'y'], { bin, env: { ...env(), GRAPE_FAKE_FAIL: '401' } }),
      (err) => err instanceof GrapeCliError && err.code !== 0 && /401/.test(err.message),
    )
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('runGrape ENOENT 给出安装指引', async () => {
  await assert.rejects(
    runGrape(['issues', 'list'], { bin: '/nonexistent/grape-kit-missing-bin', env: env() }),
    (err) => err.code === 127 && /pip install/.test(err.message),
  )
})

test('runGrape 超时 kill 并报 124', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-'))
  try {
    const slow = join(dir, 'slow')
    writeFileSync(slow, '#!/bin/sh\nsleep 5\n')
    chmodSync(slow, 0o755)
    await assert.rejects(
      runGrape(['anything'], { bin: slow, env: env(), timeoutMs: 200 }),
      (err) => err.code === 124 && /超时/.test(err.message),
    )
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('waitTask 轮询到终态返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-'))
  try {
    const bin = fakeBin(dir)
    const seq = 8000 + Math.floor(Math.random() * 1000) // 随机 seq 避免计数器文件跨次运行污染
    // scope=本测试进程 pid：计数文件跨进程隔离，杜绝撞历史运行残留导致的偶发污染
    const scopedEnv = { ...env(), GRAPE_FAKE_SCOPE: String(process.pid) }
    const r = await waitTask(seq, { timeoutSec: 5, intervalSec: 0.05, opts: { bin, env: scopedEnv } })
    assert.equal(r.json.seq, seq)
    assert.equal(r.json.status, 'completed')
    assert.ok(r.polls >= 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('waitTask 超时标记 timedOut', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-'))
  try {
    const bin = fakeBin(dir)
    const r = await waitTask(86, { timeoutSec: 0.3, intervalSec: 0.1, opts: { bin, env: { ...env(), GRAPE_FAKE_TASK_STATUS: 'running' } } })
    assert.equal(r.timedOut, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('终态集合覆盖cancelled 变体', () => {
  assert.ok(TERMINAL_STATUSES.has('cancelled') && TERMINAL_STATUSES.has('canceled'))
})

test('#104 CLI 回退无 GRAPE_BASE_URL 注入归一化默认地址（不回落 localhost:8000）', async () => {
  const { DEFAULT_BASE_URL, normalizeBaseUrl } = await import('../src/api.mjs')
  const clean = { ...env(), GRAPE_BASE_URL: '', GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }
  assert.equal(cliConfigFromEnv(clean).baseUrl, normalizeBaseUrl(DEFAULT_BASE_URL))
  assert.ok(!cliConfigFromEnv(clean).baseUrl.includes('localhost:8000'))
  assert.equal(cliConfigFromEnv({ ...clean, GRAPE_BASE_URL: '  https://self.example/app/ ' }).baseUrl, 'https://self.example')

  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-cli-'))
  try {
    const probe = join(dir, 'probe-env')
    writeFileSync(probe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'process.stdout.write(JSON.stringify({base: process.env.GRAPE_BASE_URL || ""})+"\\n")' "$@"\n`)
    chmodSync(probe, 0o755)
    const { json } = await runGrape(['anything'], { bin: probe, env: clean })
    assert.equal(json.base, normalizeBaseUrl(DEFAULT_BASE_URL), 'spawn 的 CLI 必须收到默认地址')
    assert.doesNotMatch(json.base, /localhost:8000/)
    const { json: self } = await runGrape(['anything'], { bin: probe, env: { ...clean, GRAPE_BASE_URL: 'https://self.example/' } })
    assert.equal(self.base, 'https://self.example', '已有 env 透传并归一化，不被默认覆盖')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('#104 CLI 回退严格 env > 文件 > 默认，文件通道 base_url 不被生产默认覆盖', async () => {
  const { DEFAULT_BASE_URL, normalizeBaseUrl } = await import('../src/api.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'grape-kit-cli-file-'))
  try {
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, JSON.stringify({ token: 'grape_fake_file', base_url: '  https://self-hosted.example/app/// ' }))
    const clean = { ...env(), GRAPE_BASE_URL: '', GRAPE_AUTH_FILE: cfg }
    assert.equal(cliConfigFromEnv(clean).baseUrl, 'https://self-hosted.example', '无 env 时文件通道 base_url 生效并归一化')
    assert.equal(cliConfigFromEnv({ ...clean, GRAPE_BASE_URL: 'https://env.example/' }).baseUrl, 'https://env.example', 'env 覆盖文件')

    const camelCfg = join(dir, 'config-camel.json')
    writeFileSync(camelCfg, JSON.stringify({ token: 'grape_fake_file', baseUrl: 'https://camel.example/' }))
    assert.equal(cliConfigFromEnv({ ...clean, GRAPE_AUTH_FILE: camelCfg }).baseUrl, 'https://camel.example', '兼容文件 baseUrl 驼峰字段')

    const noBaseCfg = join(dir, 'config-nobase.json')
    writeFileSync(noBaseCfg, JSON.stringify({ token: 'grape_fake_file' }))
    assert.equal(cliConfigFromEnv({ ...clean, GRAPE_AUTH_FILE: noBaseCfg }).baseUrl, normalizeBaseUrl(DEFAULT_BASE_URL), '文件缺 base_url 回落默认')

    const probe = join(dir, 'probe-env')
    writeFileSync(probe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'process.stdout.write(JSON.stringify({base: process.env.GRAPE_BASE_URL || ""})+"\\n")' "$@"\n`)
    chmodSync(probe, 0o755)
    const { json } = await runGrape(['anything'], { bin: probe, env: clean })
    assert.equal(json.base, 'https://self-hosted.example', 'spawn 的 CLI 收到文件通道地址而非生产默认')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
