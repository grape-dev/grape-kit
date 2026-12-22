import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* Issue #82：WorkBuddy doctor 凭据口径。
 * Seam = CLI 公开入口 `doctor --target workbuddy` 的用户可见输出：
 * ① 宿主 MCP 配置 mcpServers.grape-kit.env 命中而 shell 三档未命中 → shell 侧按 note 降级，不误报失败；
 * ② MCP env 未注入 → 维持既有 shell 侧口径不回归；③ 宿主配置不存在/损坏 → 未装配/配置损坏而非凭据缺失；
 * ④ 全程不回显 token 明文。skill 副本行给出影响面（工具面 / 引导面）。 */

const BIN = new URL('../grape-kit.mjs', import.meta.url).pathname

const homes = []
function home() {
  const h = mkdtempSync(join(tmpdir(), 'grape-kit-wb-cred-'))
  homes.push(h)
  return h
}
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true })
})

/** 隔离 HOME 与凭据通道：shell 三档默认清零，由用例显式注入 */
function doctorEnv(h, extraEnv = {}) {
  return {
    ...process.env,
    HOME: h,
    GRAPE_HOME: join(h, '.grape'),
    GRAPE_AUTH_FILE: join(h, 'auth.json'),
    GRAPE_API_TOKEN: '',
    GRAPE_API_TOKEN_ONCE: '',
    GRAPE_BASE_URL: '',
    GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
    ...extraEnv,
  }
}
function runDoctorCli(h, args, extraEnv = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: h,
    encoding: 'utf8',
    timeout: 60_000,
    env: doctorEnv(h, extraEnv),
  })
  assert.equal(r.status, 0, `${args.join(' ')} 应 exit 0：${r.stderr}`)
  return r
}
function runDoctor(h, extraEnv = {}) {
  return runDoctorCli(h, ['doctor', '--target', 'workbuddy'], extraEnv)
}

function writeWorkbuddyMcp(h, cfg) {
  const dir = join(h, '.workbuddy')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'mcp.json')
  writeFileSync(file, typeof cfg === 'string' ? cfg : JSON.stringify(cfg, null, 2) + '\n')
  return file
}

const lineOf = (stdout, needle) => stdout.split('\n').find((l) => l.includes(needle)) || ''

function assertNoPlaintext(r, token) {
  assert.ok(!String(r.stdout).includes(token), `stdout 不得回显 token 明文：${r.stdout}`)
  assert.ok(!String(r.stderr).includes(token), `stderr 不得回显 token 明文：${r.stderr}`)
}

test('① MCP env 命中 + shell 三档未命中：shell 行结论降级为 note，MCP 生效凭据行 [ok] 且输出含「MCP 进程实际生效」', () => {
  const TOKEN = 'grape_fake_wb_mcp_0001'
  const h = home()
  writeWorkbuddyMcp(h, {
    mcpServers: { 'grape-kit': { command: 'npx', args: ['-y', '-p', '@grape-dev/grape-kit', 'grape-kit-mcp'], env: { GRAPE_API_TOKEN: TOKEN } } },
  })

  const r = runDoctor(h)
  const mcpLine = lineOf(r.stdout, 'workbuddy MCP 进程实际生效凭据')
  assert.match(mcpLine, /^\s*\[ok\]/, `MCP env 命中应为 [ok]：${mcpLine}`)
  assert.match(mcpLine, /已注入 MCP 进程/, `MCP 行应说明凭据注入落点：${mcpLine}`)
  assert.match(r.stdout, /MCP 进程实际生效/, '输出应明确「MCP 进程实际生效」口径')

  const tokenLine = lineOf(r.stdout, '[--] GRAPE_API_TOKEN')
  assert.ok(tokenLine, `shell 侧 GRAPE_API_TOKEN 行应降级为 [--] note：\n${r.stdout}`)
  assert.match(tokenLine, /note（shell 侧未命中/, `shell 侧命中结论应标明 shell 侧：${tokenLine}`)
  assert.match(tokenLine, /MCP 进程实际生效/, `降级说明应指向 MCP 生效通道：${tokenLine}`)
  assert.doesNotMatch(r.stdout, /\[!!\][^\n]*GRAPE_API_TOKEN/, 'MCP 已生效时不得把 shell 侧缺失渲染为 [!!]')
  assert.doesNotMatch(r.stdout, /\[!!\][^\n]*当前生效凭据来源/, '凭据来源行同样按 note 降级')

  const sourceLine = lineOf(r.stdout, '当前生效凭据来源')
  assert.match(sourceLine, /^\s*\[--\]/, `凭据来源行应为 [--] note：${sourceLine}`)
  const noteOf = (l) => (l.match(/note（.*）/) || [''])[0]
  assert.equal(noteOf(tokenLine), noteOf(sourceLine), 'shell 侧两行降级说明应同源措辞（防措辞漂移）')

  assertNoPlaintext(r, TOKEN)
})

test('② MCP env 未注入 + shell 三档未命中：维持既有 [!!] 凭据缺失口径，MCP 行只给 note', () => {
  const h = home()
  writeWorkbuddyMcp(h, {
    mcpServers: { 'grape-kit': { command: 'npx', args: ['-y', '-p', '@grape-dev/grape-kit', 'grape-kit-mcp'] } },
  })

  const r = runDoctor(h)
  assert.match(r.stdout, /\[!!\] GRAPE_API_TOKEN: 未设置（需配置凭据）/, '未注入 MCP 时既有 FAIL 口径不得回归')
  const mcpLine = lineOf(r.stdout, 'workbuddy MCP 进程实际生效凭据')
  assert.match(mcpLine, /^\s*\[--\]/, `未注入 MCP env 应为 [--] 信息行：${mcpLine}`)
  assert.match(mcpLine, /未注入/, `未注入文案缺失：${mcpLine}`)
  assert.doesNotMatch(mcpLine, /\[!!\]/, '未注入 MCP env 不是失败')
})

test('③ mcp.json 不存在 / 解析失败：报未装配 / 配置损坏，MCP 凭据行不误报「凭据缺失」', () => {
  const h = home()
  const missing = runDoctor(h)
  assert.match(missing.stdout, /\[!!\][^\n]*workbuddy mcpServers\.grape-kit[^\n]*未安装/, '缺配置文件仍按未安装报条目')
  const missingLine = lineOf(missing.stdout, 'workbuddy MCP 进程实际生效凭据')
  assert.match(missingLine, /^\s*\[--\]/, `配置不存在时 MCP 凭据行应为信息行：${missingLine}`)
  assert.match(missingLine, /未装配/, `应明确未装配：${missingLine}`)
  assert.doesNotMatch(missingLine, /未设置（需配置凭据）|凭据缺失/, '未装配不得误报成凭据缺失')

  const h2 = home()
  writeWorkbuddyMcp(h2, '{ not json')
  const damaged = runDoctor(h2)
  assert.match(damaged.stdout, /\[!!\][^\n]*workbuddy mcpServers\.grape-kit[^\n]*配置损坏/, '损坏配置仍优先报配置损坏')
  const damagedLine = lineOf(damaged.stdout, 'workbuddy MCP 进程实际生效凭据')
  assert.match(damagedLine, /^\s*\[--\]/, `配置损坏时 MCP 凭据行应为信息行：${damagedLine}`)
  assert.match(damagedLine, /配置损坏/, `应指向配置损坏：${damagedLine}`)
  assert.doesNotMatch(damagedLine, /未设置（需配置凭据）|凭据缺失/, '配置损坏不得误报成凭据缺失')
  assert.ok(!String(damaged.stdout).includes('not json'), '损坏配置原文不得回显')
})

test('④ shell 有 env 凭据而 MCP 未注入：shell 行保持 [ok]，MCP 行仍为 note（两通道分列）', () => {
  const TOKEN = 'grape_fake_wb_shell_0004'
  const h = home()
  writeWorkbuddyMcp(h, {
    mcpServers: { 'grape-kit': { command: 'npx', args: ['-y', '-p', '@grape-dev/grape-kit', 'grape-kit-mcp'] } },
  })

  const r = runDoctor(h, { GRAPE_API_TOKEN: TOKEN })
  assert.match(r.stdout, /\[ok\] GRAPE_API_TOKEN: ok（shell 侧已设置/, 'shell 侧 env 命中应标出 shell 侧')
  const mcpLine = lineOf(r.stdout, 'workbuddy MCP 进程实际生效凭据')
  assert.match(mcpLine, /^\s*\[--\]/, `shell 命中不改变 MCP 未注入的 note：${mcpLine}`)
  assert.match(mcpLine, /未注入/, `${mcpLine}`)
  assertNoPlaintext(r, TOKEN)
})

test('⑤ skill 副本行给出影响面（工具面 / 引导面），不再只输出裸「未安装」', () => {
  const h = home()
  const absent = runDoctor(h)
  const absentLine = lineOf(absent.stdout, 'workbuddy skill 副本')
  assert.match(absentLine, /^\s*\[!!\]/, `未安装 skill 副本仍需可辨识：${absentLine}`)
  assert.match(absentLine, /不影响 MCP 工具面/, `应说明不影响哪一面：${absentLine}`)
  assert.match(absentLine, /引导/, `应说明影响引导面：${absentLine}`)
  assert.match(absentLine, /install --target workbuddy/, `应给出补齐命令：${absentLine}`)

  const h2 = home()
  mkdirSync(join(h2, '.workbuddy', 'skills', 'grape-remote'), { recursive: true })
  writeFileSync(join(h2, '.workbuddy', 'skills', 'grape-remote', 'SKILL.md'), '# skill\n')
  const presentLine = lineOf(runDoctor(h2).stdout, 'workbuddy skill 副本')
  assert.match(presentLine, /^\s*\[ok\]/, `已装副本仍报 ok：${presentLine}`)
})

test('⑥ 裸 doctor / 裸 doctor --probe（汇总入口）同样识别宿主 MCP 生效凭据，shell 侧按 note 降级', () => {
  const TOKEN = 'grape_fake_wb_bare_0006'
  for (const args of [['doctor'], ['doctor', '--probe']]) {
    const h = home()
    writeWorkbuddyMcp(h, {
      mcpServers: { 'grape-kit': { command: 'npx', args: ['-y', '-p', '@grape-dev/grape-kit', 'grape-kit-mcp'], env: { GRAPE_API_TOKEN: TOKEN } } },
    })

    // --probe 走本地不可达地址，避免用例访问外网；无 shell token 时不会发鉴权请求
    const r = runDoctorCli(h, args, args.includes('--probe') ? { GRAPE_BASE_URL: 'http://127.0.0.1:9' } : {})
    const tag = args.join(' ')
    const mcpLine = lineOf(r.stdout, 'workbuddy MCP 进程实际生效凭据')
    assert.match(mcpLine, /^\s*\[ok\]/, `${tag} 应输出 [ok] 宿主 MCP 生效凭据行：${mcpLine}`)
    assert.match(mcpLine, /已注入 MCP 进程/, `${tag} MCP 行应说明凭据注入落点：${mcpLine}`)

    const tokenLine = lineOf(r.stdout, '[--] GRAPE_API_TOKEN')
    assert.ok(tokenLine, `${tag} shell 侧 GRAPE_API_TOKEN 行应降级为 [--] note：\n${r.stdout}`)
    assert.match(tokenLine, /note（shell 侧未命中/, `${tag} 应标明 shell 侧未命中：${tokenLine}`)
    assert.match(tokenLine, /MCP 进程实际生效/, `${tag} 降级说明应指向 MCP 生效通道：${tokenLine}`)
    assert.doesNotMatch(r.stdout, /\[!!\][^\n]*GRAPE_API_TOKEN/, `${tag} 不得把 shell 侧缺失误报成 [!!]`)
    assert.doesNotMatch(r.stdout, /\[!!\][^\n]*当前生效凭据来源/, `${tag} 凭据来源行同样按 note 降级`)

    const sourceLine = lineOf(r.stdout, '当前生效凭据来源')
    assert.equal(
      (tokenLine.match(/note（.*）/) || [''])[0],
      (sourceLine.match(/note（.*）/) || [''])[0],
      `${tag} 两行 shell 侧降级说明应同源措辞`,
    )
    assertNoPlaintext(r, TOKEN)
  }
})