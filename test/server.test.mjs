import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer, INSTRUCTIONS } from '../src/server.mjs'
import { TOOL_NAMES } from '../src/tools.mjs'
import { GrapeApiError, api } from '../src/api.mjs'
import { GrapeCliError } from '../src/cli.mjs'

async function pair(deps) {
  // 环境隔离：屏蔽宿主真实凭据（真实机器会让 native 通道直连成功、绕开注入 mock）
  const savedAuth = process.env.GRAPE_AUTH_FILE
  const savedTok = process.env.GRAPE_API_TOKEN
  process.env.GRAPE_AUTH_FILE = '/nonexistent/grape-kit-test-auth.json'
  delete process.env.GRAPE_API_TOKEN
  const server = createServer(deps)
  const client = new Client({ name: 'test-client', version: '0.0.1' })
  const [cT, sT] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(sT), client.connect(cT)])
  const origClose = client.close.bind(client)
  client.close = async () => {
    if (savedAuth) process.env.GRAPE_AUTH_FILE = savedAuth; else delete process.env.GRAPE_AUTH_FILE
    if (savedTok) process.env.GRAPE_API_TOKEN = savedTok
    return origClose()
  }
  return client
}

test('initialize 返回 instructions（零调用自举）', async () => {
  const client = await pair()
  const info = client.getServerVersion()
  assert.equal(info.name, 'grape-kit')
  assert.match(INSTRUCTIONS, /只触发、只观察/)
  await client.close()
})

test('tools/list 返回全部精选工具（数量与 TOOL_NAMES 同源）', async () => {
  const client = await pair()
  const { tools } = await client.listTools()
  assert.equal(tools.length, TOOL_NAMES.size)
  assert.ok(tools.some((t) => t.name === 'grape_wait_task'))
  await client.close()
})

test('tools/call 走注入的 runGrape 并渲染 Markdown', async () => {
  const client = await pair({
    runGrape: async (args) => {
      assert.deepEqual(args, ['issues', 'list', '--owner', 'acme', '--repo', 'demo'])
      return { json: [{ number: 23, title: '实现登录功能', state: 'open', pipeline_status: 'coding' }] }
    },
  })
  const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'acme', repo: 'demo' } })
  assert.equal(res.isError, undefined)
  assert.match(res.content[0].text, /\| 23 \|.*实现登录功能/)
  await client.close()
})

test('tools/call issue_events 真实响应形状下全量出口命令使用调用参数（无占位符）', async () => {
  const events = Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, type: 'issue_comment', agent_type: 'qa', summary: `e${i + 1}` }))
  const client = await pair({
    runGrape: async (args) => {
      assert.deepEqual(args, ['issues', 'events', '--owner', 'acme', '--repo', 'demo', '--number', '107'])
      return { json: { events, segments: [], total: 30 } }
    },
  })
  const res = await client.callTool({ name: 'grape_get_issue_events', arguments: { owner: 'acme', repo: 'demo', number: 107 } })
  assert.equal(res.isError, undefined)
  assert.match(res.content[0].text, /grape issues events --owner acme --repo demo --number 107 --json-out/)
  assert.doesNotMatch(res.content[0].text, /<owner>|<repo>|<number>/)
  await client.close()
})

test('tools/call wait 工具带 polls 元信息与超时提示', async () => {
  const client = await pair({
    waitTask: async () => ({ json: { seq: 85, status: 'running' }, polls: 7, elapsedMs: 300, timedOut: true }),
  })
  const res = await client.callTool({ name: 'grape_wait_task', arguments: { seq: 85 } })
  assert.match(res.content[0].text, /超时/)
  assert.match(res.content[0].text, /\\[(RUN|running)\\]|执行中/)
  await client.close()
})

test('未知工具与 native 401（CLI 回退失败）都走 isError 文本', async () => {
  const client = await pair({
    runGrape: async () => { const e = new Error('HTTP 403'); e.code = 403; throw e },
  })
  const unknown = await client.callTool({ name: 'grape_nope', arguments: {} })
  assert.equal(unknown.isError, true)
  // CLI 回退失败不再吞掉 native 401：仍如实上抛 401（而非 CLI 侧 403 文案）
  const denied = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'a', repo: 'b' } })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /Missing token|401/)
  await client.close()
})

test('cancel_issue 走原生 apiModule（undefined 回归 + 新传输层）', async () => {
  const client = await pair({
    runGrape: async () => { throw new Error('CLI 不应被调用（native 通道优先）') },
  })
  const res = await client.callTool({ name: 'grape_cancel_issue', arguments: { owner: 'a', repo: 'b', number: 4 } })
  // 无真实凭据 → native 抛 401，回退 CLI → CLI 不可用 → isError 如实上抛
  // 本测试验证派发优先级：错误信息应来自 native（Missing token）而非 CLI
  assert.equal(res.isError, true)
  assert.match(res.content[0].text, /Missing token|401/)
  await client.close()
})

test('cancel_issue 有凭据时原生直调成功', async () => {
  // 注入 mock api：绕开真实网络
  const serverMod = await import('../src/server.mjs')
  const fakeApi = {
    issueDetail: async () => ({ issue_id: 11079, number: 4, title: 't' }),
    cancelIssue: async (id) => ({ ok: true, issue_id: id }),
    resumeIssue: async (id) => ({ ok: true, issue_id: id }),
    startIssue: async (id) => ({ ok: true, issue_id: id }),
  }
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const server = serverMod.createServer({})
  const client = new Client({ name: 't', version: '0' })
  const [cT, sT] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(sT), client.connect(cT)])
  // monkeypatch tools.mjs 内部 dynamic import 不可行——改为直接验证 run() 的 apiModule 注入路径
  const { findTool } = await import('../src/tools.mjs')
  const t = findTool('grape_cancel_issue')
  const r = await t.run({ owner: 'a', repo: 'b', number: 4 }, { runGrape: null, apiModule: fakeApi })
  assert.deepEqual(r, { ok: true, issue_id: 11079 })
  await client.close()
})

async function withNative(method, impl, fn) {
  const orig = api[method]
  api[method] = impl
  try {
    return await fn()
  } finally {
    api[method] = orig
  }
}

test('native 401 且 CLI 缺失时回抛原始 401：输出 token 指引，不误导安装 CLI', async () => {
  await withNative('taskStatus', async () => {
    throw new GrapeApiError('grape API 401: invalid token', {
      status: 401,
      hint: 'token 无效或过期：在 Grape WebUI → 设置 → API Keys 重新生成，并更新 GRAPE_API_TOKEN / ~/.grape/config.json',
    })
  }, async () => {
    let cliCalled = 0
    const client = await pair({
      runGrape: async () => {
        cliCalled += 1
        throw new GrapeCliError('找不到 grape CLI（bin=grape）', { code: 127 })
      },
    })
    const res = await client.callTool({ name: 'grape_get_task_status', arguments: { seq: 1 } })
    assert.equal(cliCalled, 1)
    assert.equal(res.isError, true)
    assert.match(res.content[0].text, /401/)
    assert.match(res.content[0].text, /WebUI → 设置 → API Keys 重新生成/)
    assert.doesNotMatch(res.content[0].text, /安装|pip install/)
    await client.close()
  })
})

test('native 401 且 CLI 可用时沿用 CLI 结果', async () => {
  await withNative('taskStatus', async () => {
    throw new GrapeApiError('Missing token: 请设置 GRAPE_API_TOKEN', { status: 401 })
  }, async () => {
    const client = await pair({
      runGrape: async (args) => {
        assert.deepEqual(args, ['events', 'detail', '--seq', '5'])
        return { json: { seq: 5, status: 'running' } }
      },
    })
    const res = await client.callTool({ name: 'grape_get_task_status', arguments: { seq: 5 } })
    assert.equal(res.isError, undefined)
    assert.match(res.content[0].text, /RUN|running|执行中/)
    await client.close()
  })
})

test('URL 不可达（status 0）不回退 CLI，原错误上抛', async () => {
  await withNative('taskStatus', async () => {
    throw new GrapeApiError('无法连接 https://unreachable.test（ECONNREFUSED）', {
      status: 0,
      hint: '检查 GRAPE_BASE_URL 是否正确 / 网络可达',
    })
  }, async () => {
    let cliCalled = 0
    const client = await pair({
      runGrape: async () => {
        cliCalled += 1
        return { json: { seq: 1, status: 'completed' } }
      },
    })
    const res = await client.callTool({ name: 'grape_get_task_status', arguments: { seq: 1 } })
    assert.equal(cliCalled, 0)
    assert.equal(res.isError, true)
    assert.match(res.content[0].text, /grape API 失败（0）/)
    assert.match(res.content[0].text, /网络可达/)
    await client.close()
  })
})

/* ── Issue #27：自管理五工具的服务端面（INSTRUCTIONS 纪律 + 零执行派发） ── */

const stubLifecycle = () => ({
  readKitVersion: () => '0.4.0',
  async aggregateVersion() {
    return {
      kitVersion: '0.4.0', latestVersion: '0.5.0', updateAvailable: true, updateState: 'newer',
      updateNotice: '有新版本 0.4.0 → 0.5.0',
      grapeCli: { status: 'ok', bin: 'grape', version: 'grape 0.3.4' },
      server: { baseUrl: 'https://grape.test', reachable: true, contractVersion: '2.1.0' },
      credentials: { configured: true, sourceKind: 'env', source: '环境变量 GRAPE_API_TOKEN' },
    }
  },
  async checkForUpdate() {
    return { currentVersion: '0.4.0', latestVersion: '0.5.0', state: 'newer', updateAvailable: true, updateNotice: '有新版本 0.4.0 → 0.5.0' }
  },
  detectInstallForm() {
    return {
      form: 'global', evidence: '包路径位于全局前缀下',
      upgradeCommand: 'npm i -g @grape-dev/grape-kit', guidance: '全局安装形态', restartHint: '需重启宿主会话',
    }
  },
  detectHostStatus() {
    return [
      { host: 'opencode', label: 'opencode', state: 'installed', installed: true, path: '/h/.config/opencode/opencode.jsonc', entry: 'mcp.grape', skillsDir: '/h/.config/opencode/skills' },
      { host: 'workbuddy', label: 'workbuddy', state: 'missing', installed: false, path: '/h/.workbuddy/mcp.json', entry: 'mcpServers.grape-kit', skillsDir: '/h/.workbuddy/skills' },
    ]
  },
})

test('INSTRUCTIONS 第 8 条：自管理工具属用户决策层，只生成命令不执行', () => {
  assert.match(INSTRUCTIONS, /8\.\s*自管理/)
  assert.match(INSTRUCTIONS, /grape_kit_version/)
  assert.match(INSTRUCTIONS, /grape_kit_check_update/)
  for (const name of ['grape_kit_upgrade', 'grape_kit_install', 'grape_kit_uninstall']) {
    assert.ok(INSTRUCTIONS.includes(name), `INSTRUCTIONS 应点名 ${name}`)
  }
  assert.match(INSTRUCTIONS, /只生成命令|不执行/, '纪律必须写明写工具只生成命令')
  assert.match(INSTRUCTIONS, /用户确认|用户同意/, '纪律必须写明执行前需用户确认')
})

test('自管理五工具经 server 派发：返回 Markdown，且不触碰 CLI / API 执行通道', async () => {
  let execCount = 0
  const forbidden = async () => { execCount++; throw new Error('写工具不得走执行通道') }
  const client = await pair({ runGrape: forbidden, lifecycleModule: stubLifecycle() })
  const cases = [
    ['grape_kit_version', {}, /版本全景/],
    ['grape_kit_check_update', {}, /更新检查/],
    ['grape_kit_upgrade', {}, /npm i -g @grape-dev\/grape-kit/],
    ['grape_kit_install', { target: 'workbuddy' }, /install --target workbuddy/],
    ['grape_kit_uninstall', { target: 'opencode' }, /uninstall --target opencode/],
  ]
  for (const [name, args, re] of cases) {
    const res = await client.callTool({ name, arguments: args })
    assert.equal(res.isError, undefined, `${name} 不应报错：${res.content?.[0]?.text?.slice(0, 200)}`)
    assert.match(res.content[0].text, re, `${name} 渲染`)
  }
  assert.equal(execCount, 0, '五个自管理工具都不得触发 runGrape/执行通道')
  await client.close()
})

/* ── QA 第 5 轮（PR #61）：INSTRUCTIONS 的 403 边界（含 session-only 只读 GET）
 * 第 6 轮复审后换券单列为第四类，第 9 轮再单列 user_only 为第五类；类别数断言放宽为 三/四/五，避免本用例随拆分误红。 ── */

test('INSTRUCTIONS 403 分类：tk_ 专属 / 仓库未纳管 / session-only 只读 GET', () => {
  assert.match(INSTRUCTIONS, /403 分[三四五]类/)
  assert.match(INSTRUCTIONS, /session[- ]only|只读 GET|只读端点/, '必须点名 session-only 只读 GET 这一类')
  assert.match(INSTRUCTIONS, /grape_list_pulls|pulls/i, '应给出只读 PR 工具作为示例')
  assert.match(INSTRUCTIONS, /git-repo pulls|WebUI/, '应给交回后的替代通道')
})

/* ── QA 第 6 轮（PR #61 head b4d02f6 复审）：换券有本地写盘副作用，不属于只读 GET ──
 * `grape_git_credential` 换一次性本仓券并写 `.grape/git-askpass.sh` / `.cmd` 与 `.git/info/exclude`，
 * 与 CONTRIBUTING §6「例外只读 GET 端点必须无副作用」矛盾；INSTRUCTIONS 必须单列一类。 */

test('INSTRUCTIONS 换券单列：grape_git_credential 不得并入 session-only 只读 GET', () => {
  assert.match(INSTRUCTIONS, /403 分[三四五]类/, '类别数断言随拆分放宽（三/四/五）')
  const readOnlyLine = INSTRUCTIONS.split('\n').find((l) => /session[- ]only|只读 GET/.test(l)) || ''
  assert.ok(readOnlyLine, '应保留 session-only 只读 GET 这一类')
  assert.doesNotMatch(readOnlyLine, /grape_git_credential/, '换券不得再并入只读 GET 列表（有写盘副作用）')
  assert.match(INSTRUCTIONS, /换券[^\n]*(写盘副作用|副作用)/, '换券必须单列，并写明本地写盘副作用')
  const credentialLine = INSTRUCTIONS.split('\n').find((l) => /换券[^\n]*(写盘副作用|副作用)/.test(l)) || ''
  assert.match(credentialLine, /grape_git_credential/, '换券这一类应点名 grape_git_credential')
  assert.match(credentialLine, /tk_|tko_/, '换券应写明需会话级 tk_/tko_')
  assert.match(credentialLine, /askpass/i, '换券应点名实际写盘产物（git-askpass）')
})

/* ── QA 第 9 轮：confirm-done 是 user_only 端点，不得混入 tk_ 专属一类 ──
 * 混列会让模型按「换 tk_ 会话」方向处理，而正确方向是用户级 grape_ / Web JWT / GRAPE_CLI_MODE=USER。 */

test('INSTRUCTIONS 403 分类：confirm-done 属 user_only，不得列入 tk_ 专属端点', () => {
  const tkLine = INSTRUCTIONS.split('\n').find((l) => /tk_ 专属端点/.test(l)) || ''
  assert.ok(tkLine, '应保留 tk_ 专属端点这一类')
  assert.match(tkLine, /review-pass|review-reject/, 'tk_ 专属一类应点名审核决策端点')
  assert.doesNotMatch(tkLine, /confirm[-_]done/, 'confirm-done 是 user_only，不得列入 tk_ 专属')
  const userLine = INSTRUCTIONS.split('\n').find((l) => /user[_ ]only/i.test(l)) || ''
  assert.ok(userLine, '应单列 user_only 一类')
  assert.match(userLine, /confirm[-_]done/, 'user_only 一类应点名 confirm-done')
  assert.match(userLine, /grape_|Web JWT|GRAPE_CLI_MODE=USER/, '应给出用户级凭据下一步')
})

/* ── QA 复审（PR #81）S3：新增工具面必须同步 INSTRUCTIONS 路由指引 ──
 * 事件重试 vs resume 的边界、设备凭据 scope 的入口，都要让模型在零调用自举时知道选哪个工具。 */

test('INSTRUCTIONS 路由：事件重试（vs resume）与设备凭据 scope 入口', () => {
  assert.match(INSTRUCTIONS, /grape_retry_event/, '应点名事件重试工具')
  assert.match(INSTRUCTIONS, /grape_resume_issue/, '应写清与整条 issue 恢复的区别')
  assert.match(INSTRUCTIONS, /grape_list_runtime_credentials/, '应点名设备凭据列表入口')
  assert.match(INSTRUCTIONS, /grape_switch_credential_scope/, '应点名设备凭据 scope 切换工具')
})

/* ── Issue #103（QA 第 1 轮打回项）：INSTRUCTIONS「Grape 会话」段与跨载体确认门一致 ── */

test('INSTRUCTIONS Grape 会话段：用户级凭据边界与 ensure/send/recall 确认门', () => {
  assert.match(INSTRUCTIONS, /Grape 会话/, 'INSTRUCTIONS 应有 Grape 会话段')
  assert.match(INSTRUCTIONS, /用户级\s*grape_|tk_\/tko_/, '应说明用户级凭据边界')
  assert.match(INSTRUCTIONS, /最近 20 条/, '应披露会话列表 20 条上限')
  const confirmLine = INSTRUCTIONS.split('\n').find((l) => /grape_ensure_issue_chat/.test(l) && /grape_recall_chat_message/.test(l)) || ''
  assert.ok(confirmLine, 'INSTRUCTIONS 应以同一句覆盖 ensure/send/recall 确认门')
  for (const name of ['grape_ensure_issue_chat', 'grape_send_chat_message', 'grape_recall_chat_message']) {
    assert.ok(confirmLine.includes(name), `确认门句应覆盖 ${name}`)
  }
  assert.match(confirmLine, /必须先向用户确认/, '确认门须首句标明必须先向用户确认')
})

/* ── Issue #105：兜底 JSON 与错误出口共用递归脱敏器 ── */

test('#105 server 渲染异常兜底走 fallbackJson：含 token 载荷不回显本体/前缀', async () => {
  const tok = 'tko_server_fallback_secret_1'
  let thrown = false
  const payload = {
    GRAPE_SESSION_TOKEN: tok,
    get session() {
      if (!thrown) { thrown = true; throw new Error('render boom') }
      return { id: 'tkos_fallback', status: 'active' }
    },
  }
  await withNative('takeoverGet', async () => payload, async () => {
    const client = await pair({})
    const res = await client.callTool({ name: 'grape_takeover_status', arguments: { session_id: 'tkos_fallback' } })
    assert.equal(res.isError, undefined, res.content?.[0]?.text)
    const text = res.content[0].text
    assert.ok(text.includes('*******'), text)
    assert.ok(!text.includes(tok), text)
    assert.ok(!text.includes(tok.slice(0, 8)), text)
    await client.close()
  })
})

test('#105 server 错误消息（message/detailErrors/hint）脱敏：tk_/grape_/Bearer 片段零残留', async () => {
  const secrets = ['tk_err_secret_123456', 'grape_err_key_654321', 'Bearer errJwt.secret.value']
  await withNative('taskStatus', async () => {
    const e = new GrapeApiError(`grape API 500: 回显 ${secrets[0]} / ${secrets[1]}`, {
      status: 500,
      hint: `debug ${secrets[2]} / ${secrets[0]}`,
    })
    e.detailErrors = [`invalid ${secrets[1]}`, `${secrets[2]}`]
    throw e
  }, async () => {
    const client = await pair({})
    const res = await client.callTool({ name: 'grape_get_task_status', arguments: { seq: 1 } })
    assert.equal(res.isError, true)
    const text = res.content[0].text
    assert.ok(text.includes('*******'), text)
    for (const s of secrets) assert.ok(!text.includes(s), `不得含 ${s}：${text}`)
    assert.ok(!text.includes('errJwt.secret'), text)
    await client.close()
  })
})

test('#105 server 错误出口保留工具名恢复指引，仅抹除敏感值', async () => {
  const tok = 'tko_err_secret_9876'
  const hint = '用 grape_takeover_start 重开接管；换券用 grape_git_credential；审核决策用 grape_review_pass'
  await withNative('taskStatus', async () => {
    throw new GrapeApiError(`grape API 500: 回显 ${tok}`, { status: 500, hint })
  }, async () => {
    const client = await pair({})
    const res = await client.callTool({ name: 'grape_get_task_status', arguments: { seq: 1 } })
    assert.equal(res.isError, true)
    const text = res.content[0].text
    assert.ok(text.includes(hint), `错误提示的工具名指引必须保留：${text}`)
    assert.ok(!text.includes(tok), text)
    await client.close()
  })
})

test('#105 server 常规成功渲染出口统一脱敏：工具渲染文本中的 token 片段不回显', async () => {
  const tok = 'tk_render_visible_12345'
  const client = await pair({
    runGrape: async () => ({ json: [{ number: 7, title: `回调 ${tok}`, state: 'open' }] }),
  })
  const res = await client.callTool({ name: 'grape_list_issues', arguments: { owner: 'a', repo: 'b' } })
  assert.equal(res.isError, undefined, res.content?.[0]?.text)
  const text = res.content[0].text
  assert.ok(!text.includes(tok), `常规 render 不得回显 token：${text}`)
  assert.ok(text.includes('*******'), text)
  await client.close()
})
