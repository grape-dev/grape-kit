import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { api } from '../src/api.mjs'
import { findTool, TOOL_NAMES } from '../src/tools.mjs'

/* ── Issue #53：PR / diff / QA 结论只读工具（不扩大写 PR / 合 PR 能力） ──
 * seam（公开接口）：api 只读端点封装（Authorization 可断言）+ 工具 native/render。 */

const ISO = { GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json', GRAPE_BASE_URL: 'https://unit.example' }
const envWith = (patch) => ({ ...ISO, ...patch })

function stubFetch(responder) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    const r = responder(u, opts)
    calls.push({ url: u, auth: opts.headers?.Authorization || '', method: opts.method })
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, restore: () => { globalThis.fetch = orig } }
}

function withEnv(patch, fn) {
  const saved = {
    tok: process.env.GRAPE_API_TOKEN, sess: process.env.GRAPE_SESSION_TOKEN, base: process.env.GRAPE_BASE_URL, auth: process.env.GRAPE_AUTH_FILE,
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of [['GRAPE_API_TOKEN', saved.tok], ['GRAPE_SESSION_TOKEN', saved.sess], ['GRAPE_BASE_URL', saved.base], ['GRAPE_AUTH_FILE', saved.auth]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })
}

const PULLS = {
  pulls: [
    { number: 57, title: 'merge release into dev', state: 'merged', head: { ref: 'release/0.5.3-next.0' }, base: { ref: 'dev' }, user: { login: 'grape_bot' }, html_url: 'https://gitcode.com/o/r/pull/57', updated_at: '2026-12-02T10:00:00Z' },
    { number: 56, title: 'feat: #50 review', state: 'open', head: { ref: 'feat/issue-50' }, base: { ref: 'dev' }, user: { login: 'grape_bot' }, html_url: 'https://gitcode.com/o/r/pull/56', updated_at: '2026-12-02T09:00:00Z' },
  ],
}

// 实测（PR #61）：被调端点返回裸数组（无 _pagination），且忽略 page/per_page。
const FILES = [
  { filename: 'src/api.mjs', status: 'modified', additions: 10, deletions: 2, patch: { diff: '@@ -1,2 +1,3 @@\n+auth' } },
  { filename: 'test/readonly-tools.test.mjs', status: 'added', additions: 40, deletions: 0, patch: { diff: '@@ -0,0 +1,40 @@' } },
]
// 若上游（如 CLI 合并多页后）给了 _pagination，changed_files 才是权威总数。
const FILES_PAGED = { _pagination: { page: 1, per_page: 100, total_pages: 1, changed_files: 24, has_more: false }, files: FILES }

test('T1 只读工具齐备：4 个工具、描述声明只读、无写/合并入参', () => {
  for (const name of ['grape_list_pulls', 'grape_get_pull', 'grape_get_pull_files', 'grape_get_issue_review_result']) {
    const t = findTool(name)
    assert.ok(t, `缺 ${name}`)
    assert.match(t.description, /只读/, `${name} 描述必须声明只读`)
    assert.equal(t.schema.type, 'object')
  }
  for (const name of ['grape_list_pulls', 'grape_get_pull', 'grape_get_pull_files']) {
    const props = Object.keys(findTool(name).schema.properties)
    for (const forbidden of ['merge', 'approve', 'body', 'title', 'head', 'base']) {
      assert.ok(!props.includes(forbidden), `${name} 不得带写 PR 入参 ${forbidden}`)
    }
  }
  assert.ok(TOOL_NAMES.has('grape_get_issue_review_result'))
})

test('T2 list_pulls：GET /api/git-repo/{o}/{r}/pulls（会话级凭据），state/page 透传', async () => {
  const s = stubFetch(() => ({ status: 200, body: PULLS }))
  try {
    await api.listPulls('o', 'r', { state: 'open', page: 2, per_page: 10, env: envWith({ GRAPE_SESSION_TOKEN: 'tko_sess' }) })
    assert.match(s.calls[0].url, /\/api\/git-repo\/o\/r\/pulls\?/)
    assert.match(s.calls[0].url, /state=open/)
    assert.match(s.calls[0].url, /page=2/)
    assert.match(s.calls[0].url, /per_page=10/)
    assert.equal(s.calls[0].auth, 'Bearer tko_sess')
    assert.equal(s.calls[0].method, 'GET')
  } finally { s.restore() }
})

test('T2b list_pulls 默认 state=open（与既有工具一致，不悄悄放大为 all）', async () => {
  const s = stubFetch(() => ({ status: 200, body: PULLS }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      await findTool('grape_list_pulls').native({ owner: 'o', repo: 'r' })
    })
    assert.match(s.calls[0].url, /state=open/, '未传 state 时应默认 open')
  } finally { s.restore() }
})

test('T3 get_pull / pull_files：单 PR 与 diff 文件清单端点（会话级凭据）', async () => {
  const s = stubFetch((u) => (/\/files/.test(u) ? { status: 200, body: FILES } : { status: 200, body: { number: 56, title: 'x' } }))
  try {
    const env = envWith({ GRAPE_SESSION_TOKEN: 'tko_sess' })
    await api.getPull('o', 'r', 56, { env })
    await api.pullFiles('o', 'r', 56, { env })
    assert.match(s.calls[0].url, /\/api\/git-repo\/o\/r\/pulls\/56$/)
    assert.match(s.calls[1].url, /\/api\/git-repo\/o\/r\/pulls\/56\/files$/, '端点忽略 page/per_page，不得再拼分页参数')
    assert.doesNotMatch(s.calls[1].url, /page=|per_page=/, '不得向不分页的端点传空转参数')
    assert.ok(s.calls.every((c) => c.auth === 'Bearer tko_sess'))
  } finally { s.restore() }
})

test('R1 list_pulls render：表格列出编号/标题/状态/分支/作者', async () => {
  const s = stubFetch(() => ({ status: 200, body: PULLS }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_list_pulls')
      const json = await t.native({ owner: 'o', repo: 'r', state: 'all' })
      const out = t.render(json)
      assert.match(out, /\|\s*#\s*\|/, '应渲染表头')
      assert.match(out, /57/)
      assert.match(out, /merge release into dev/)
      assert.match(out, /merged/)
      assert.match(out, /release\/0\.5\.3-next\.0/)
      assert.match(out, /grape_bot/)
    })
  } finally { s.restore() }
})

test('R2 get_pull render：真实 merge_readiness（ready/verdict + fields 嵌套）不再判 undefined', async () => {
  // 实测 PR #61 真实 payload：mergeable/can_merge_check 在 merge_readiness.fields 内，判据是 ready/verdict
  const s = stubFetch(() => ({
    status: 200,
    body: {
      number: 61, title: 'feat: #53 接管产物落盘', state: 'open', html_url: 'https://gitcode.com/o/r/pull/61',
      head: { ref: 'feat/issue-53' }, base: { ref: 'dev' }, user: { login: 'grape_bot' },
      merge_readiness: {
        ready: false,
        verdict: 'not_mergeable',
        label: '待评审/不可合入',
        summary: '待评审/不可合入：mergeable=false（PR 不可合并，存在冲突或未满足合并条件）',
        missing: [{ code: 'mergeable', message: 'mergeable=false（PR 不可合并）', warning: false }],
        warnings: [],
        fields: { mergeable: false, can_merge_check: false, approval_reviewers_required_passed: true },
      },
    },
  }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_pull')
      const out = t.render(await t.native({ owner: 'o', repo: 'r', number: 61 }))
      assert.match(out, /feat: #53 接管产物落盘/)
      assert.match(out, /open/)
      assert.match(out, /feat\/issue-53/)
      assert.match(out, /https:\/\/gitcode\.com\/o\/r\/pull\/61/)
      assert.match(out, /not_mergeable/, '应读 merge_readiness.verdict')
      assert.match(out, /ready=false/, '应读 merge_readiness.ready')
      assert.match(out, /mergeable: false/, 'fields.mergeable 必须取到值')
      assert.match(out, /can_merge_check: false/)
      assert.match(out, /approval_reviewers_required_passed: true/, 'fields.approval_reviewers_required_passed 必须取到值')
      assert.doesNotMatch(out, /undefined/, '真实 payload 下任何判读字段都不得是 undefined')
      assert.match(out, /不可合并/)
      assert.match(out, /grape_get_pull_files/, 'render 必须给出下一步动作')
    })
  } finally { s.restore() }
})

test('R2b get_pull render：ready=true 判可合并；扁平旧形态仍兼容', async () => {
  const t = findTool('grape_get_pull')
  const ready = t.render({
    number: 1, title: 'ok',
    merge_readiness: { ready: true, verdict: 'mergeable', label: '可合入', fields: { mergeable: true, can_merge_check: true, approval_reviewers_required_passed: true } },
  })
  assert.match(ready, /可合并/)
  assert.match(ready, /ready=true/)
  const flat = t.render({ number: 2, title: 'legacy', merge_readiness: { mergeable: true, can_merge_check: false, approval_reviewers_required_passed: true } })
  assert.match(flat, /mergeable: true/)
  assert.match(flat, /can_merge_check: false/)
  assert.match(flat, /不可合并/)
})

test('R2c 渲染别名兼容：source_branch/target_branch、merge_status、additions_count/deletions_count/path', () => {
  const list = findTool('grape_list_pulls').render([{
    number: 9, title: 'alias', state: 'open', source_branch: 'feat/x', target_branch: 'dev',
    merge_status: 'blocked', user: { login: 'bob' }, updated_at: '2026-12-02T00:00:00Z',
  }])
  assert.match(list, /feat\/x → dev/)
  assert.match(list, /blocked/)

  const pull = findTool('grape_get_pull').render({
    number: 9, title: 'alias', state: 'open', source_branch: 'feat/x', target_branch: 'dev', merge_status: 'blocked',
  })
  assert.match(pull, /feat\/x → dev/)
  assert.match(pull, /blocked/)

  const files = findTool('grape_get_pull_files').render([
    { path: 'src/alias.mjs', status: 'modified', additions_count: 3, deletions_count: 1 },
  ])
  assert.match(files, /src\/alias\.mjs/)
  assert.match(files, /\|\s*3\s*\|/)
  assert.match(files, /\|\s*1\s*\|/)
})

test('R3 pull_files render：裸数组（真实形态）+ 文件清单/增删行/diff 存在性', async () => {
  const s = stubFetch(() => ({ status: 200, body: FILES }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_pull_files')
      const out = t.render(await t.native({ owner: 'o', repo: 'r', number: 56 }))
      assert.match(out, /src\/api\.mjs/)
      assert.match(out, /test\/readonly-tools\.test\.mjs/)
      assert.match(out, /modified/)
      assert.match(out, /added/)
      assert.match(out, /变更文件[:：]\s*2/, '裸数组按实际条数报总数')
      assert.match(out, /diff/, '应标注是否含 diff')
      assert.doesNotMatch(out, /has_more|undefined/, '裸数组不得渲染空转分页断言')
    })
  } finally { s.restore() }
})

test('R3b pull_files render：响应自带 _pagination 时 changed_files 为权威总数', () => {
  const t = findTool('grape_get_pull_files')
  const out = t.render(FILES_PAGED)
  assert.match(out, /变更文件[:：]\s*24/, '有 _pagination 时以 changed_files 为准')
  assert.doesNotMatch(out, /undefined/)
  // schema 不再暴露空转分页参数
  assert.deepEqual(Object.keys(t.schema.properties), ['owner', 'repo', 'number'])
  assert.doesNotMatch(t.description, /has_more=true 时传 page=2|默认 per_page=100/, '描述不得再断言不存在的分页契约')
})

test('R4 review_result：从 issue 事件 + review_point 派生 QA 结论（打回）', async () => {
  const s = stubFetch((u) => {
    if (/\/events$/.test(u)) {
      return {
        status: 200,
        body: {
          events: [
            { seq: 101, event_type: 'a2a_event', agent_type: 'coding', status: 'completed', summary: 'coding done' },
            {
              seq: 102, event_type: 'review_reject', agent_type: 'qa', status: 'completed', summary: 'PR 未覆盖测试',
              structured_output: { decision: 'reject', reason: '缺少失败用例', evidence: 'npm test 未覆盖 required_auth' },
            },
          ],
        },
      }
    }
    return {
      status: 200,
      body: {
        number: 53, issue_id: 9001,
        review_point: { status: 'rejected', references: 'PR #56' },
        pipeline: { review_status: 'rejected' },
      },
    }
  })
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'rejected')
      assert.equal(json.seq, 102)
      assert.match(json.reason, /缺少失败用例/)
      assert.match(json.evidence, /required_auth/)
      const out = t.render(json)
      assert.match(out, /rejected|未通过/)
      assert.match(out, /缺少失败用例/)
      assert.match(out, /review_reject/)
    })
  } finally { s.restore() }
})

test('R5 review_result：通过态与「无审核事件」显式区分', async () => {
  const pass = stubFetch(() => ({
    status: 200,
    body: { events: [{ seq: 5, event_type: 'review_pass', agent_type: 'qa', status: 'completed', summary: 'ok', structured_output: JSON.stringify({ decision: 'pass', evidence: '两轴审查通过' }) }] },
  }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'passed')
      assert.match(t.render(json), /passed|通过/)
    })
  } finally { pass.restore() }

  const none = stubFetch(() => ({ status: 200, body: { events: [{ seq: 1, event_type: 'issue_opened', agent_type: 'vod' }], review_point: { status: '' } } }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'unknown')
      assert.match(t.render(json), /未发现审核事件|unknown/)
    })
  } finally { none.restore() }
})

test('R5b review_result：a2a 派发/进行中事件不算审核决定（实测 Issue #53 场景）', async () => {
  const s = stubFetch((u) => {
    if (/\/events$/.test(u)) {
      return {
        status: 200,
        body: {
          events: [
            { seq: 157329, event_type: 'a2a_event', agent_type: 'qa', status: 'completed', summary: 'A2A: → qa' },
            { seq: 157355, event_type: 'a2a_event', agent_type: 'coding', status: 'running', summary: 'A2A: → coding' },
          ],
        },
      }
    }
    return { status: 200, body: { number: 53, review_point: null, pipeline: { review_status: 'pending' } } }
  })
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'unknown', '派发事件不得派生审核结论')
      assert.equal(json.seq, 0, '不得把派发 seq 当最近决定')
      assert.deepEqual(json.events, [], '无决定事件时 events 必须为空')
      assert.equal(json.review_status, 'pending', 'review_status 仅作独立字段')
      const out = t.render(json)
      assert.match(out, /未发现审核事件/)
      assert.doesNotMatch(out, /最近决定/)
      assert.doesNotMatch(out, /157329|A2A/)
    })
  } finally { s.restore() }
})

test('R5c review_result：done / confirm_done 事件类型不得兜底为 passed', async () => {
  const s = stubFetch((u) => {
    if (/\/events$/.test(u)) {
      return {
        status: 200,
        body: { events: [{ seq: 9, event_type: 'confirm_done', agent_type: 'qa', status: 'completed', summary: 'done' }] },
      }
    }
    return { status: 200, body: { number: 53 } }
  })
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'unknown')
      assert.deepEqual(json.events, [])
      assert.match(t.render(json), /未发现审核事件/)
    })
  } finally { s.restore() }
})

test('R5d review_result：review_passed / review_approved 变体同样算决定事件（与 verdict 口径一致）', async () => {
  for (const type of ['review_passed', 'review_approved']) {
    const s = stubFetch((u) => {
      if (/\/events$/.test(u)) return { status: 200, body: { events: [{ seq: 7, event_type: type, agent_type: 'qa', status: 'completed' }] } }
      return { status: 200, body: { number: 53 } }
    })
    try {
      await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
        const t = findTool('grape_get_issue_review_result')
        const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
        assert.equal(json.verdict, 'passed', `${type} 应派生 passed`)
        assert.equal(json.seq, 7, `${type} 应被视为决定事件`)
        assert.equal(json.events.length, 1)
      })
    } finally { s.restore() }
  }
})

test('R6 只读工具身份边界：pulls 需会话级 tko_；缺省输出 required_auth 可读', async () => {
  const s = stubFetch(() => ({ status: 200, body: PULLS }))
  try {
    await withEnv({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: undefined }, async () => {
      const t = findTool('grape_list_pulls')
      const json = await t.native({ owner: 'o', repo: 'r' })
      assert.ok(json.required_auth)
      const out = t.render(json)
      assert.match(out, /required_auth/)
      assert.match(out, /tko_/)
    })
    assert.equal(s.calls.length, 0)
  } finally { s.restore() }
})

test('R6b 只读端点：AUTH_SESSION / AUTH_USER 两种 token 均缺失 → required_auth（不发请求）', async () => {
  const s = stubFetch(() => ({ status: 200, body: {} }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: undefined, GRAPE_API_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.ok(json.required_auth, '两种身份 token 均缺失应输出 required_auth')
      const out = t.render(json)
      assert.match(out, /required_auth/)
      assert.match(out, /tko_/)
    })
    assert.equal(s.calls.length, 0, '缺凭据时不得发出任何请求')
  } finally { s.restore() }
})

test('R6c request-finish 内部读会话在仅 tko_ 时走会话凭据，不静默跳过 coding 产物校验', async () => {
  const s = stubFetch((u) => {
    if (/\/takeover\/sessions\/tkos_req$/.test(u)) return { status: 200, body: { session: { id: 'tkos_req', agent_type: 'coding' } } }
    return { status: 200, body: { ok: true, requested: true } }
  })
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }, async () => {
      const t = findTool('grape_takeover_finish')
      const json = await t.native({ session_id: 'tkos_req', summary: '完成', request_only: true })
      assert.ok(json.coding_evidence_warning, '仅 tko_ 时也必须读到 coding 会话并给出缺项 warning')
      assert.equal(json.coding_evidence_warning.missing.length, 3)
    })
    assert.match(s.calls[0].url, /\/api\/takeover\/sessions\/tkos_req$/)
    assert.ok(s.calls.every((c) => c.auth === 'Bearer tko_sess'), '内部会话读取与 request-finish 都应用 tko_')
  } finally { s.restore() }
})

test('R6d required_auth 指引按端点区分：pulls 读取不再误写 progress / request-finish', async () => {
  const s = stubFetch(() => ({ status: 200, body: {} }))
  try {
    await withEnv({ GRAPE_API_TOKEN: 'grape_user', GRAPE_SESSION_TOKEN: undefined, GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }, async () => {
      const json = await findTool('grape_get_pull').native({ owner: 'o', repo: 'r', number: 56 })
      assert.ok(json.required_auth)
      assert.match(json.required_auth.hint, /get_pull|pulls/, '指引应指向该只读端点/工具')
      assert.doesNotMatch(json.required_auth.hint, /progress \/ request-finish/, '不得把只读 PR 读取说成 progress/request-finish')
    })
    assert.equal(s.calls.length, 0)
  } finally { s.restore() }
})

test('R7 会话凭据可来自 GRAPE_AUTH_FILE 指向的 .grape-takeover-token（落盘文件通道）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gk-ro-'))
  const s = stubFetch(() => ({ status: 200, body: PULLS }))
  try {
    const authFile = join(dir, '.grape-takeover-token')
    writeFileSync(authFile, JSON.stringify({ token: 'tko_from_file', base_url: 'https://unit.example' }))
    await withEnv({ GRAPE_AUTH_FILE: authFile, GRAPE_SESSION_TOKEN: undefined, GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_list_pulls')
      const json = await t.native({ owner: 'o', repo: 'r' })
      assert.ok(!json.required_auth, '文件通道里的会话凭据应被接受')
      assert.match(t.render(json), /57/)
    })
    assert.equal(s.calls[0].auth, 'Bearer tko_from_file')
  } finally { s.restore(); rmSync(dir, { recursive: true, force: true }) }
})

test('R8 只读工具不新增写 PR / 合 PR 端点（HTTP 方法全为 GET）', async () => {
  const s = stubFetch(() => ({ status: 200, body: { ...PULLS, ...FILES } }))
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      for (const [name, args] of [
        ['grape_list_pulls', { owner: 'o', repo: 'r' }],
        ['grape_get_pull', { owner: 'o', repo: 'r', number: 56 }],
        ['grape_get_pull_files', { owner: 'o', repo: 'r', number: 56 }],
      ]) {
        await findTool(name).native(args)
      }
    })
    assert.ok(s.calls.every((c) => c.method === 'GET'), '只读工具只能 GET')
  } finally { s.restore() }
})
/* ── QA 第 5 轮（PR #61）：描述默认值与 native 一致 / 接管窗口限定 / 渲染兜底下一步 / verdict 单一口径 ── */

test('T1b 只读 PR 三工具描述限定接管窗口，并给交回后的替代通道（tko_ 吊销后仍能核对 PR）', () => {
  for (const name of ['grape_list_pulls', 'grape_get_pull', 'grape_get_pull_files']) {
    const d = findTool(name).description
    assert.match(d, /接管(会话)?(窗口|期间)/, `${name} 描述应限定为接管会话内`)
    assert.match(d, /git-repo pulls|WebUI/, `${name} 描述应给交回后替代通道（grape git-repo pulls / WebUI）`)
  }
})

test('T2c list_pulls 描述默认 state 与 native 默认一致（默认 open，看已合并需显式 state=all）', () => {
  const t = findTool('grape_list_pulls')
  assert.match(t.description, /默认 state=open/, '描述默认值必须是 open')
  assert.doesNotMatch(t.description, /默认 state=all/, '描述不得写默认 all（与 native target 相反）')
  assert.match(t.schema.properties.state.description, /默认 open/, 'schema 描述默认值也必须是 open')
})

test('R9 四个只读 render 的异常兜底都带下一步动作（不裸回显 JSON）', () => {
  for (const name of ['grape_list_pulls', 'grape_get_pull', 'grape_get_pull_files', 'grape_get_issue_review_result']) {
    const out = findTool(name).render(null)
    assert.match(out, /下一步/, `${name} 兜底必须给出下一步动作`)
  }
})

test('R10 决定事件判据单一：只有 status=passed 而无 decision/verdict/review_* 类型的事件不算审核决定', async () => {
  const s = stubFetch((u) => {
    if (/\/events$/.test(u)) return { status: 200, body: { events: [{ seq: 11, event_type: 'node_event', agent_type: 'qa', status: 'passed', summary: 'node status only' }] } }
    return { status: 200, body: { number: 53 } }
  })
  try {
    await withEnv({ GRAPE_SESSION_TOKEN: 'tko_sess', GRAPE_API_TOKEN: undefined }, async () => {
      const t = findTool('grape_get_issue_review_result')
      const json = await t.native({ owner: 'o', repo: 'r', number: 53 })
      assert.equal(json.verdict, 'unknown', '入选用与取值必须是同一判据（status 不单独构成决定事件）')
      assert.deepEqual(json.events, [])
    })
  } finally { s.restore() }
})

/* ── QA 第 7 轮（PR #61 head 47bb0c5）：结论渲染必须给出可执行的下一步（AGENTS「render() 必须给出下一步动作」） ── */

test('R11 review_result 有结论时结尾带下一步：passed 指向人工合入、rejected 指向修复后重提', () => {
  const t = findTool('grape_get_issue_review_result')
  const pass = t.render({
    issue_number: 53, verdict: 'passed', review_status: 'done',
    events: [{ seq: 5, event_type: 'review_pass', agent_type: 'qa', status: 'completed' }],
  })
  assert.match(pass, /下一步：/, '有结论时 render 结尾必须带「下一步」')
  assert.match(pass, /人工|合入/, 'passed 的下一步要说明结论如何流转到人工（合入不由本工具完成）')

  const reject = t.render({
    issue_number: 53, verdict: 'rejected', reason: 'README 计数口径不一致',
    events: [{ seq: 6, event_type: 'review_reject', agent_type: 'qa', status: 'completed' }],
  })
  assert.match(reject, /下一步：/, '有结论时 render 结尾必须带「下一步」')
  assert.match(reject, /修复|重提/, 'rejected 的下一步要说明回到修复并重新提审')
})

test('R12 review_result verdict=unknown 时下一步是动作而非原因复述：直读事件流或等 QA 决定后重读', () => {
  const out = findTool('grape_get_issue_review_result').render({ issue_number: 53, verdict: 'unknown', events: [], review_status: 'pending' })
  assert.match(out, /未发现审核事件/, '仍要说明未知原因')
  assert.match(out, /下一步：/, 'unknown 也要给出下一步动作')
  assert.match(out, /grape_get_issue_events/, 'unknown 的下一步应指向直读事件流')
  assert.match(out, /等.{0,20}QA|QA.{0,20}决定/, 'unknown 的下一步应说明等 QA 节点产出决定后重读')
})

/* ── Issue #74：设备凭据 scope 面——list_runtime_credentials 属只读集合，两个写工具不得混入 ── */
test('T1c 只读集合纳入 grape_list_runtime_credentials，两个写工具排除', () => {
  const ro = findTool('grape_list_runtime_credentials')
  assert.ok(ro, '缺 grape_list_runtime_credentials')
  assert.match(ro.description, /只读/, 'list_runtime_credentials 描述必须声明只读')
  assert.deepEqual(Object.keys(ro.schema.properties || {}), [], '只读端点不接受写参数')
  assert.ok(!ro.native.name.includes('scope') && !ro.render.name.includes('scope'), '只读工具不得复用切换实现')

  for (const name of ['grape_retry_event', 'grape_switch_credential_scope']) {
    const t = findTool(name)
    assert.ok(t, `缺 ${name}`)
    assert.doesNotMatch(t.description, /只读/, `${name} 是写动作，不得标为只读`)
  }
})

test('T1d list_runtime_credentials 只发 GET（不写任何凭据状态）', async () => {
  const s = stubFetch(() => ({ status: 200, body: { credentials: [] } }))
  try {
    await withEnv({ GRAPE_API_TOKEN: 'grape_user', GRAPE_AUTH_FILE: '/nonexistent/gk-test-auth.json' }, async () => {
      await findTool('grape_list_runtime_credentials').native({})
    })
    assert.equal(s.calls.length, 1)
    assert.equal(s.calls[0].method, 'GET')
    assert.match(s.calls[0].url, /\/api\/settings\/runtime-credentials$/)
  } finally { s.restore() }
})
