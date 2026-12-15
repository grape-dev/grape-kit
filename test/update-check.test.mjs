import assert from 'node:assert/strict'
import { test, beforeEach, afterEach, after } from 'node:test'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { rmSync, existsSync } from 'node:fs'

/* AC4（QA 复审）：update-check 缓存路径单源 grapeHome() 优先读 GRAPE_HOME——测试不接管该变量时，
 * 外部继承的 GRAPE_HOME 会把缓存引到外部目录且跨用例共享同一文件互相污染
 * （QA 实测 GRAPE_HOME=<dir> npm test → 13 红）。每个用例独立指向尚不存在的 <tmp>/.grape：
 * 既隔离继承值，也顺带覆盖 writeCache「目录自动创建」路径。 */
const OUTER_GRAPE_HOME = process.env.GRAPE_HOME
const ucDirs = []
beforeEach(() => {
  const d = mkdtempSync(join(tmpdir(), 'grape-kit-uc-'))
  ucDirs.push(d)
  process.env.GRAPE_HOME = join(d, '.grape')
})
afterEach(() => {
  if (OUTER_GRAPE_HOME === undefined) delete process.env.GRAPE_HOME
  else process.env.GRAPE_HOME = OUTER_GRAPE_HOME
})
after(() => { for (const d of ucDirs) rmSync(d, { recursive: true, force: true }) })

const CACHE = () => join(process.env.GRAPE_HOME, 'grape-kit-update-check.json')

/** 临时 HOME（不预建 .grape）：返回 home 与恢复函数（缓存隔离由上方 GRAPE_HOME 接管，HOME 仅兜底） */
function withTempHome() {
  const home = mkdtempSync(join(tmpdir(), 'grape-kit-update-home-'))
  const prev = process.env.HOME
  process.env.HOME = home
  return { home, restore: () => { process.env.HOME = prev; rmSync(home, { recursive: true, force: true }) } }
}

// update-check 的缓存路径是模块常量（homedir 固定），测试通过注入 fetch/now/env 控制，
// 缓存文件侧通过 mock existsSync/readFileSync 隔离——这里用注入参数覆盖全部外部 IO 判断。

async function loadMod(cacheHit) {
  // 动态改写 cachePath：通过临时 HOME 不可行（模块加载时已固化），改为注入判定
  const mod = await import('../src/update-check.mjs')
  return mod
}

test('checkUpdate：registry 有新版本 → 返回 {latest}', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.2', {
    now: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.3.3' }) }),
    env: {},
  })
  assert.deepEqual(r, { latest: '0.3.3', cached: false })
})

test('checkUpdate：已是最新 → null', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.3', {
    now: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.3.3' }) }),
    env: {},
  })
  assert.equal(r, null)
})

test('checkUpdate：网络失败 → 静默 null（绝不抛错）', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.2', {
    now: 1,
    fetchImpl: async () => { throw new Error('network down') },
    env: {},
  })
  assert.equal(r, null)
})

test('checkUpdate：GRAPE_KIT_SKIP_UPDATE_CHECK=1 → 直接 null 不打网络', async () => {
  const { checkUpdate } = await loadMod()
  let called = 0
  const r = await checkUpdate('0.3.2', {
    now: 1,
    fetchImpl: async () => { called++; return { ok: true, json: async () => ({ version: '9.9.9' }) } },
    env: { GRAPE_KIT_SKIP_UPDATE_CHECK: '1' },
  })
  assert.equal(r, null)
  assert.equal(called, 0)
})

test('checkUpdate：非 2xx registry 响应 → null', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.2', {
    now: 1,
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    env: {},
  })
  assert.equal(r, null)
})

test('checkUpdate：GRAPE_KIT_NO_UPDATE_CHECK=1（别名开关）→ 直接 null 不打网络', async () => {
  const { checkUpdate } = await loadMod()
  let called = 0
  const r = await checkUpdate('0.3.2', {
    now: 1,
    fetchImpl: async () => { called++; return { ok: true, json: async () => ({ version: '9.9.9' }) } },
    env: { GRAPE_KIT_NO_UPDATE_CHECK: '1' },
  })
  assert.equal(r, null)
  assert.equal(called, 0)
})

test('checkUpdate：本地版本高于 latest → null（semver 比较，非字符串不等）', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.10', {
    now: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.3.9' }) }),
    env: {},
  })
  assert.equal(r, null)
})

test('checkUpdate：本地预发布低于同号正式版 → 提示', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.3-rc.1', {
    now: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.3.3' }) }),
    env: {},
  })
  assert.deepEqual(r, { latest: '0.3.3', cached: false })
})

test('checkUpdate：本地正式版高于 latest 预发布 → null', async () => {
  const { checkUpdate } = await loadMod()
  const r = await checkUpdate('0.3.3', {
    now: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.3.3-rc.1' }) }),
    env: {},
  })
  assert.equal(r, null)
})

test('checkUpdate：24h 缓存命中 → 同一新版本只提示一次且不再请求 registry', async () => {
  const { checkUpdate } = await loadMod()
  mkdirSync(dirname(CACHE()), { recursive: true })
  writeFileSync(CACHE(), JSON.stringify({ checkedAt: Date.now(), latest: '0.3.9' }))
  let called = 0
  const fetchImpl = async () => { called++; throw new Error('should not hit registry') }
  const first = await checkUpdate('0.3.2', { fetchImpl, env: {} })
  assert.deepEqual(first, { latest: '0.3.9', cached: true })
  const second = await checkUpdate('0.3.2', { fetchImpl, env: {} })
  assert.equal(second, null)
  assert.equal(called, 0)
})

test('checkUpdate：24h 缓存过期 → 重新请求 registry', async () => {
  const { checkUpdate } = await loadMod()
  mkdirSync(dirname(CACHE()), { recursive: true })
  writeFileSync(CACHE(), JSON.stringify({ checkedAt: 1, latest: '0.3.9' }))
  let called = 0
  const r = await checkUpdate('0.3.2', {
    now: 1 + 24 * 3600 * 1000,
    fetchImpl: async () => { called++; return { ok: true, json: async () => ({ version: '0.4.0' }) } },
    env: {},
  })
  assert.equal(called, 1)
  assert.deepEqual(r, { latest: '0.4.0', cached: false })
})

test('checkUpdate：HOME 下无 .grape 目录时自动创建缓存，24h 去重仍生效', async () => {
  const { checkUpdate } = await loadMod()
  const { home, restore } = withTempHome()
  try {
    let called = 0
    const fetchImpl = async () => { called++; return { ok: true, json: async () => ({ version: '9.9.9' }) } }
    const first = await checkUpdate('0.3.2', { now: Date.now(), fetchImpl, env: {} })
    assert.deepEqual(first, { latest: '9.9.9', cached: false })
    const cacheFile = CACHE()
    assert.ok(existsSync(cacheFile), '应自动创建 ~/.grape 并落盘缓存')
    const second = await checkUpdate('0.3.2', { now: Date.now(), fetchImpl, env: {} })
    assert.equal(second, null)
    assert.equal(called, 1, '缓存命中后不应再次请求 registry')
  } finally { restore() }
})

test('checkUpdate：registry 异常时落 24h 退避缓存，下次不再请求', async () => {
  const { checkUpdate } = await loadMod()
  const { home, restore } = withTempHome()
  try {
    let called = 0
    const first = await checkUpdate('0.3.2', {
      now: Date.now(),
      fetchImpl: async () => { called++; throw new Error('registry down') },
      env: {},
    })
    assert.equal(first, null)
    const cache = JSON.parse(readFileSync(CACHE(), 'utf-8'))
    assert.equal(cache.latest, '', '失败路径也应落空结果缓存')
    assert.equal(typeof cache.checkedAt, 'number')
    const second = await checkUpdate('0.3.2', {
      now: Date.now(),
      fetchImpl: async () => { called++; return { ok: true, json: async () => ({ version: '9.9.9' }) } },
      env: {},
    })
    assert.equal(second, null)
    assert.equal(called, 1, '24h 内不应重试 registry')
  } finally { restore() }
})

test('checkUpdate：非 2xx 响应同样落 24h 退避缓存', async () => {
  const { checkUpdate } = await loadMod()
  const { home, restore } = withTempHome()
  try {
    let called = 0
    await checkUpdate('0.3.2', {
      now: Date.now(),
      fetchImpl: async () => { called++; return { ok: false, status: 500, json: async () => ({}) } },
      env: {},
    })
    assert.ok(existsSync(CACHE()))
    await checkUpdate('0.3.2', {
      now: Date.now(),
      fetchImpl: async () => { called++; return { ok: true, json: async () => ({ version: '9.9.9' }) } },
      env: {},
    })
    assert.equal(called, 1)
  } finally { restore() }
})

test('formatUpdateNotice：doctor 与 MCP 共用文案，包含两个等价开关', async () => {
  const { formatUpdateNotice } = await loadMod()
  const msg = formatUpdateNotice('0.3.2', '0.3.3')
  assert.match(msg, /^有新版本 0\.3\.2 → 0\.3\.3（npm i -g @grape-dev\/grape-kit 更新，npx 用户/)
  assert.match(msg, /GRAPE_KIT_SKIP_UPDATE_CHECK=1/)
  assert.match(msg, /GRAPE_KIT_NO_UPDATE_CHECK=1/)
})

// semver 单源：doctor「CHANGELOG 版本节」复用此实现，锁定多段 prerelease（连字符不截断）行为
test('compareVersions：数值按位比较、多段 prerelease 不截断', async () => {
  const { compareVersions } = await import('../src/update-check.mjs')
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('0.5.3', '0.5.3'), 0)
  assert.equal(compareVersions('0.5.3-next.2', '0.5.3'), -1)
  assert.equal(compareVersions('0.5.3-next.2', '0.5.3-next.10'), -1)
  assert.equal(compareVersions('0.5.3-2', '0.5.3-next'), -1)
  // 连字符多段 prerelease 整段比较（旧副本 split('-', 2) 会截断成 0）
  assert.equal(compareVersions('0.5.3-next-beta', '0.5.3-next'), 1)
  assert.equal(compareVersions('0.5.3-next', '0.5.3-next-beta'), -1)
  // 不可解析 → null（未知态）
  assert.equal(compareVersions('not-a-version', '0.5.3'), null)
})
