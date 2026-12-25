import { test } from 'node:test'
import assert from 'node:assert/strict'

import { api } from '../src/api.mjs'
import { findTool, TOOL_NAMES, TOOLS } from '../src/tools.mjs'

/* ── 事件级重试 + 设备凭据 scope：工具面此前完全没有这两类能力 ──
 *
 * 背景（实测缺口）：
 * - 节点失败后 kit 无任何重试入口（`grape commands | grep -i retry` 只有两个无关的
 *   org 命令），agent 只能请用户去 WebUI 点「重试」；
 * - Workers 设备页有「个人 ↔ 仓库」scope 切换按钮，但 kit 既没有对应 API 封装也没有
 *   工具，个人级设备无法脚本化转成仓库级。
 *
 * seam：api 端点封装（URL/method/body 可断言）+ 工具 schema/buildArgs/native/render。 */

const ISO = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }

function stubFetch(responder) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    const r = responder(u, opts)
    calls.push({ url: u, method: opts.method, body: opts.body, auth: opts.headers?.Authorization || '' })
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200, headers: { 'content-type': 'application/json' },
    })
  }
  return { calls, restore: () => { globalThis.fetch = orig } }
}

function withEnv(patch, fn) {
  const keys = ['GRAPE_API_TOKEN', 'GRAPE_SESSION_TOKEN', 'GRAPE_BASE_URL', 'GRAPE_AUTH_FILE']
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  return Promise.resolve(fn()).finally(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
    }
  })
}

const USER_ENV = { ...ISO, GRAPE_API_TOKEN: 'grape_test_token' }

/* ── 工具存在性与描述硬规矩 ── */

test('R1 三个新工具齐备并登记到 TOOL_NAMES', () => {
  for (const name of ['grape_retry_event', 'grape_list_runtime_credentials', 'grape_switch_credential_scope']) {
    assert.ok(findTool(name), `缺 ${name}`)
    assert.ok(TOOL_NAMES.has(name), `${name} 未登记 TOOL_NAMES`)
    const t = findTool(name)
    assert.equal(t.schema.type, 'object')
    assert.equal(typeof t.render, 'function', `${name} 必须有 render（不能只回显 JSON）`)
    assert.equal(typeof t.buildArgs, 'function', `${name} 必须有 buildArgs（401 回退 CLI 通道）`)
  }
})

test('R2 retry_event 描述讲清「什么时候别用」+ 决策门在首句', () => {
  const d = findTool('grape_retry_event').description
  const firstSentence = d.split('。')[0]
  assert.match(firstSentence, /用户决策层动作/, '决策门必须是描述首句（AGENTS.md 规矩 4）')
  assert.match(firstSentence, /必须向用户确认/, '决策门首句必须显式向用户确认')
  assert.match(d, /什么时候用/)
  assert.match(d, /什么时候别用/)
  assert.match(d, /grape_resume_issue/, '必须点明与 resume 的区别')
  assert.match(d, /必须向用户确认/, '决策门必须显式')
  assert.match(d, /回读判据/, '必须带回读判据')
})

test('R2b list_runtime_credentials 描述同时写清「什么时候用」与「什么时候别用」', () => {
  const d = findTool('grape_list_runtime_credentials').description
  assert.match(d, /什么时候用/, 'AGENTS 五规矩第 1 条：必须写什么时候用')
  assert.match(d, /什么时候别用/, 'AGENTS 五规矩第 1 条：只读工具同样要写什么时候别用')
  assert.match(d, /grape_worker_onboard/, '须指明建凭据走 grape_worker_onboard')
  assert.match(d, /grape_switch_credential_scope/, '须指明切 scope 走 grape_switch_credential_scope')
  assert.match(d, /只读/, '须明示本工具只读无副作用')
})

test('R3 switch_credential_scope 描述讲清与 convert 的边界，且不指路不存在的工具', () => {
  const d = findTool('grape_switch_credential_scope').description
  const firstSentence = d.split('。')[0]
  assert.match(firstSentence, /用户决策层动作/, '决策门必须是描述首句（AGENTS.md 规矩 4）')
  assert.match(firstSentence, /必须向用户确认/, '决策门首句必须显式向用户确认')
  assert.match(d, /什么时候用/)
  assert.match(d, /什么时候别用/)
  assert.match(d, /grape_convert_skill/)
  assert.match(d, /仓库归属组织/, '必须讲明「改仓库归属组织」不在本工具范围')
  assert.ok(!/grape_migrate_repo/.test(d), '不得指向不存在的工具 grape_migrate_repo（模型会调必败工具）')
  assert.match(d, /必须向用户确认/)
})

test('R3b 所有工具描述引用的 grape_* 工具名都必须登记在 TOOL_NAMES', () => {
  const missing = []
  for (const t of TOOLS) {
    for (const ref of String(t.description || '').match(/grape_[a-z0-9_]+/g) || []) {
      if (!TOOL_NAMES.has(ref)) missing.push(`${t.name} → ${ref}`)
    }
  }
  assert.deepEqual(missing, [], `描述引用了不存在的工具：${missing.join(', ')}`)
})

/* ── api 端点封装 ── */

test('R4 redispatchEvent：POST 到 /redispatch，local_only/refresh_binding 走 query', async () => {
  const s = stubFetch(() => ({ status: 200, body: { ok: true, task_id: 9 } }))
  try {
    await withEnv(USER_ENV, async () => {
      await api.redispatchEvent(123, { localOnly: true, refreshBinding: true })
    })
    assert.equal(s.calls[0].method, 'POST')
    assert.match(s.calls[0].url, /\/api\/events\/123\/redispatch/)
    assert.match(s.calls[0].url, /local_only=true/)
    assert.match(s.calls[0].url, /refresh_binding=true/)
  } finally { s.restore() }
})

test('R5 redispatchEvent：clear_self_loop 走 body（带 reason）', async () => {
  const s = stubFetch(() => ({ status: 200, body: { ok: true } }))
  try {
    await withEnv(USER_ENV, async () => {
      await api.redispatchEvent(7, { clearSelfLoop: true, reason: 'owner confirmed loop is fixed' })
    })
    const body = JSON.parse(s.calls[0].body)
    assert.equal(body.clear_self_loop, true)
    assert.equal(body.reason, 'owner confirmed loop is fixed')
  } finally { s.restore() }
})

test('R6 redispatchEvent：默认不带任何可选参数（原样重放语义）', async () => {
  const s = stubFetch(() => ({ status: 200, body: { ok: true } }))
  try {
    await withEnv(USER_ENV, async () => { await api.redispatchEvent(5) })
    assert.ok(!/local_only/.test(s.calls[0].url))
    assert.ok(!/refresh_binding/.test(s.calls[0].url))
    assert.equal(s.calls[0].body, undefined)
  } finally { s.restore() }
})

test('R7 credentialScope：repo 作用域带 repo_key/repo_keys，去重去空', async () => {
  const s = stubFetch(() => ({ status: 200, body: { scope: 'repo', repo_keys: ['gitcode:a/b'] } }))
  try {
    await withEnv(USER_ENV, async () => {
      await api.credentialScope(11, { scope: 'repo', repoKeys: ['gitcode:a/b', ' gitcode:a/b ', ''], repoKey: 'gitcode:c/d' })
    })
    assert.equal(s.calls[0].method, 'PUT')
    assert.match(s.calls[0].url, /\/api\/settings\/runtime-credentials\/11\/scope/)
    const body = JSON.parse(s.calls[0].body)
    assert.equal(body.scope, 'repo')
    assert.deepEqual(body.repo_keys, ['gitcode:a/b', 'gitcode:c/d'], '去重且去空')
    assert.equal(body.repo_key, 'gitcode:a/b', '首个为主仓库')
  } finally { s.restore() }
})

test('R8 credentialScope：user 作用域不带任何仓库键（服务端会 400 repo_key_not_allowed）', async () => {
  const s = stubFetch(() => ({ status: 200, body: { scope: 'user' } }))
  try {
    await withEnv(USER_ENV, async () => {
      await api.credentialScope(11, { scope: 'user', repoKeys: ['gitcode:a/b'] })
    })
    const body = JSON.parse(s.calls[0].body)
    assert.equal(body.scope, 'user')
    assert.ok(!('repo_key' in body), 'user scope 不得带 repo_key')
    assert.ok(!('repo_keys' in body), 'user scope 不得带 repo_keys')
  } finally { s.restore() }
})

/* ── 工具入参校验 ── */

test('R9 retry_event 拒绝非正数 seq，并指路拿 seq 的工具', async () => {
  const t = findTool('grape_retry_event')
  for (const bad of [0, -1, 'abc', undefined]) {
    await assert.rejects(() => t.native({ seq: bad }), (e) => {
      assert.equal(e.status, 400)
      assert.match(e.hint || '', /grape_get_issue_events/, '必须指路怎么拿 seq')
      return true
    })
  }
})

test('R10 retry_event 的 clear_self_loop 缺 reason 直接本地拒绝（不白跑一次 400）', async () => {
  const t = findTool('grape_retry_event')
  await assert.rejects(
    () => t.native({ seq: 9, clear_self_loop: true }),
    (e) => { assert.equal(e.status, 400); assert.match(e.message, /reason/); return true },
  )
})

test('R11 switch_credential_scope 拒绝 global，并解释为什么', async () => {
  const t = findTool('grape_switch_credential_scope')
  await assert.rejects(
    () => t.native({ cid: 1, scope: 'global' }),
    (e) => { assert.equal(e.status, 400); assert.match(e.hint || '', /global/); return true },
  )
})

test('R12 switch_credential_scope：scope=repo 缺 repo_keys 本地拒绝', async () => {
  const t = findTool('grape_switch_credential_scope')
  await assert.rejects(
    () => t.native({ cid: 1, scope: 'repo' }),
    (e) => { assert.equal(e.status, 400); assert.match(e.hint || '', /repo_keys/); return true },
  )
})

/* ── buildArgs（401 回退 CLI 通道） ── */

test('R13 retry_event buildArgs 产出 CLI 参数', () => {
  const t = findTool('grape_retry_event')
  assert.deepEqual(t.buildArgs({ seq: 42 }), ['events', 'redispatch', '--seq', '42'])
  assert.deepEqual(
    t.buildArgs({ seq: 42, local_only: true }),
    ['events', 'redispatch', '--seq', '42', '--local_only', 'true'],
  )
  const withLoop = t.buildArgs({ seq: 42, clear_self_loop: true, reason: 'r' })
  assert.equal(JSON.parse(withLoop[withLoop.indexOf('--json') + 1]).clear_self_loop, true)
})

test('R14 switch_credential_scope buildArgs 用 --cid + --json（CLI 无 --scope/--repo_keys 字段级选项）', () => {
  const t = findTool('grape_switch_credential_scope')
  const repo = t.buildArgs({ cid: 3, scope: 'repo', repo_keys: 'gitcode:a/b, gitcode:c/d,gitcode:a/b' })
  assert.deepEqual(repo.slice(0, 7),
    ['settings', 'runtime', 'credential', 'scope', '--cid', '3', '--json'])
  assert.equal(repo.length, 8, '只允许 --cid + --json 两个选项（其余字段走请求体）')
  assert.ok(!repo.includes('--scope') && !repo.includes('--repo_keys'), 'CLI 拒绝这两个选项')
  // 请求体与服务端语义一致：scope=repo 带 repo_key 首值 + 去重后的 repo_keys
  assert.deepEqual(JSON.parse(repo[7]), {
    scope: 'repo', repo_key: 'gitcode:a/b', repo_keys: ['gitcode:a/b', 'gitcode:c/d'],
  })
  const user = t.buildArgs({ cid: 3, scope: 'user', repo_keys: 'gitcode:a/b' })
  assert.deepEqual(user.slice(0, 7), ['settings', 'runtime', 'credential', 'scope', '--cid', '3', '--json'])
  assert.deepEqual(JSON.parse(user[7]), { scope: 'user' }, 'user scope 不得带仓库键')
})

/* ── render：必须给下一步，不能只回显 JSON ── */

test('R15 retry_event render：回读仍 failed 时明确劝阻连续重派', () => {
  const out = findTool('grape_retry_event').render({
    seq: 42, task_id: 9, verified_status: 'failed',
  })
  assert.match(out, /#42/)
  assert.match(out, /仍.*failed|failed/)
  assert.match(out, /不要连续重派/)
})

test('R16 retry_event render：恢复后给出跟进方式', () => {
  const out = findTool('grape_retry_event').render({
    seq: 42, task_id: 9, verified_status: 'running',
  })
  assert.match(out, /grape_get_task_status|grape_get_issue_events/)
  assert.match(out, /30s/, '必须提示幂等回放窗口，避免误判重复派发')
})

test('R16b retry_event render：pending/completed/cancelled 等非失败非执行中状态也必须给下一步', () => {
  for (const st of ['pending', 'completed', 'cancelled']) {
    const out = findTool('grape_retry_event').render({
      seq: 42, task_id: 9, verified_status: st,
    })
    assert.match(out, new RegExp(st), `应回显回读状态 ${st}`)
    assert.match(out, /grape_get_task_status|grape_get_issue_events/, `${st} 分支必须给复核入口`)
  }
})

test('R16c retry_event native 回填 local_only/refresh_binding，render 显式标注实际选项', async () => {
  const s = stubFetch((u) => {
    if (u.includes('/api/events/detail/')) return { status: 200, body: { status: 'running' } }
    return { status: 200, body: { ok: true, seq: 42, task_id: 9 } }
  })
  try {
    await withEnv(USER_ENV, async () => {
      const t = findTool('grape_retry_event')
      const out = await t.native({ seq: 42, local_only: true, refresh_binding: true })
      const text = t.render(out)
      assert.match(text, /本机重试/, 'native 必须回填 local_only 供 render 标注')
      assert.match(text, /重建/, 'native 必须回填 refresh_binding 供 render 标注')
    })
  } finally { s.restore() }
})

test('R16d 源码注释不再残留旧工具数 54 口径', async () => {
  const { readFile } = await import('node:fs/promises')
  const stale = new RegExp(['tools/list ', '54', '|54 ', '工具'].join(''))
  for (const f of ['scripts/smoke.mjs', 'grape-kit.mjs']) {
    const src = await readFile(new URL(`../${f}`, import.meta.url), 'utf8')
    assert.doesNotMatch(src, stale, `${f} 残留旧工具数，应同步为 58`)
  }
})

test('R17 switch_credential_scope render 给出复核动作', () => {
  const out = findTool('grape_switch_credential_scope').render({
    cid: 3, scope: 'repo', repo_key: 'gitcode:a/b', repo_keys: ['gitcode:a/b'],
  })
  assert.match(out, /已切换为 repo/)
  assert.match(out, /grape_list_runtime_credentials/, '必须给复核入口')
})

test('R18 list_runtime_credentials render 空态指路接入', () => {
  const out = findTool('grape_list_runtime_credentials').render({ credentials: [], total: 0 })
  assert.match(out, /grape_worker_onboard/)
})

test('R18b list_runtime_credentials render 非空凭据输出 6 列表头与真实值', () => {
  const out = findTool('grape_list_runtime_credentials').render({
    credentials: [
      { id: 11, name: '本机设备', scope: 'repo', owner: 'alice', status: 'active', repo_keys: ['gitcode:a/b', 'gitcode:c/d'] },
      { id: 12, name: '临时设备', scope: 'user', owner: 'bob', status: 'disabled', repo_key: 'gitcode:e/f' },
      { id: 13, name: '无仓库设备', scope: 'user', owner: 'carol', status: 'active' },
    ],
    total: 3,
  })
  const lines = out.split('\n')
  const headerIdx = lines.findIndex((l) => l === '| id | name | scope | owner | status | repo_keys |')
  assert.ok(headerIdx >= 0, `必须输出 6 列表头，实际输出：\n${out}`)
  assert.equal(lines[headerIdx + 1], '| --- | --- | --- | --- | --- | --- |', '表头后必须有分隔行')
  const rowLines = lines.slice(headerIdx + 2).filter((l) => l.startsWith('|'))
  assert.equal(rowLines.length, 3, '3 条凭据应渲染 3 行')
  assert.equal(rowLines[0], '| 11 | 本机设备 | repo | alice | active | gitcode:a/b, gitcode:c/d |')
  assert.equal(rowLines[1], '| 12 | 临时设备 | user | bob | disabled | gitcode:e/f |')
  assert.equal(rowLines[2], '| 13 | 无仓库设备 | user | carol | active | - |')
  assert.ok(!/\|  \|/.test(out), '不得出现空单元格')
})

/* ── 凭据通道边界：端点身份错配必须渲染 required_auth，不裸抛 403 ──
 *
 * 对比 grape-bot 的 feat/issue-74 实现时发现的真实缺陷：我原先的三个工具都没有
 * 在 native 里捕获 required_auth，且 api 层没显式指定 AUTH_USER——会话级 tk_/tko_
 * 调用 user_only 端点时会裸抛 403，渲染层拿到的是异常而不是可读的通道指引。
 * 修复：api 层显式 auth: AUTH_USER；native 层 try/catch → requiredAuthOrThrow。 */

test('R19 redispatchEvent 显式使用用户级凭据通道（AUTH_USER）', async () => {
  // 端点 x-token-scope=user_only：api 层必须显式选身份，否则身份错配不会被识别
  const s = stubFetch(() => ({ status: 200, body: { ok: true } }))
  try {
    await withEnv(USER_ENV, async () => { await api.redispatchEvent(9) })
    assert.equal(s.calls[0].auth, 'Bearer grape_test_token', '必须走用户级 grape_ 通道')
  } finally { s.restore() }
})

test('R20 runtimeCredentials / credentialScope 显式使用用户级凭据通道', async () => {
  const s = stubFetch(() => ({ status: 200, body: { credentials: [] } }))
  try {
    await withEnv(USER_ENV, async () => {
      await api.runtimeCredentials()
      await api.credentialScope(3, { scope: 'user' })
    })
    assert.equal(s.calls[0].auth, 'Bearer grape_test_token')
    assert.equal(s.calls[1].auth, 'Bearer grape_test_token')
  } finally { s.restore() }
})

test('R21 三个工具在 required_auth 时返回可渲染结构而非抛异常', async () => {
  // 构造客户端身份错配：只有会话级 tk_，被要求用户级
  const s = stubFetch(() => ({ status: 403, body: { error_code: 'FORBIDDEN' } }))
  try {
    await withEnv({ ...ISO, GRAPE_SESSION_TOKEN: 'tk_session_only', GRAPE_API_TOKEN: undefined }, async () => {
      for (const [name, args] of [
        ['grape_retry_event', { seq: 9 }],
        ['grape_list_runtime_credentials', {}],
        ['grape_switch_credential_scope', { cid: 3, scope: 'user' }],
      ]) {
        let out
        try {
          out = await findTool(name).native(args)
        } catch (e) {
          // 身份错配未被识别 → 裸抛，说明通道声明缺失
          assert.fail(`${name} 应返回 required_auth 结构，实际抛出: ${e.message}`)
        }
        assert.ok(out && out.required_auth, `${name} 应返回 required_auth 结构`)
        assert.equal(out.required_auth.code, 'required_auth')
        // 渲染必须给下一步而不是回显 JSON
        const text = findTool(name).render(out)
        assert.match(text, /凭据|credential|GRAPE_API_TOKEN/i, `${name} 渲染应给通道指引`)
      }
    })
  } finally { s.restore() }
})

/* ── 死代码清理（QA#N3）：migrateRepo 无工具消费者、无测试，超出三工具范围 ── */

test('R22 api 不残留无消费者的 migrateRepo（工具面 58 项无 grape_migrate_repo）', () => {
  assert.equal(TOOL_NAMES.has('grape_migrate_repo'), false)
  assert.equal(typeof api.migrateRepo, 'undefined', 'migrateRepo 无工具消费者即死代码，应删除')
})
