import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SETUP = new URL('../grape-kit.mjs', import.meta.url).pathname

/* 临时 HOME 统一登记，文件级 after 钩子收尾（用例中途失败也不残留临时目录） */
const homes = []
function home() {
  const h = mkdtempSync(join(tmpdir(), 'grape-kit-home-'))
  homes.push(h)
  return h
}
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true })
})

function run(args, h, extraEnv = {}) {
  return spawnSync(process.execPath, [SETUP, ...args], {
    encoding: 'utf8',
    // AC4（QA 复审）：显式清 GRAPE_HOME/GRAPE_AUTH_FILE——不隔离时外部继承值会让
    // doctor/update-check 的 grapeHome() 指向外部目录（QA 实测 GRAPE_HOME=x npm test 13 红）
    // DSH_HOME/GRAPE_DSH_PATCH 同属路径逃生口：宿主环境导出时会把 dsh 检出成已装配
    env: { ...process.env, HOME: h, GRAPE_HOME: '', GRAPE_AUTH_FILE: '', DSH_HOME: '', GRAPE_DSH_PATCH: '', ...extraEnv },
    timeout: 30_000,
  })
}

function runTTY(args, h, extraEnv = {}) {
  const setupPath = fileURLToPath(new URL('../grape-kit.mjs', import.meta.url))
  const script = `
Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
process.argv = [process.execPath, ${JSON.stringify(setupPath)}, ...process.argv.slice(1)]
await import(${JSON.stringify(pathToFileURL(setupPath).href)})
`
  return spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: h, GRAPE_HOME: '', GRAPE_AUTH_FILE: '', DSH_HOME: '', GRAPE_DSH_PATCH: '', ...extraEnv },
    timeout: 30_000,
  })
}

function seedConfig(h) {
  // 模拟用户既有 opencode.jsonc：含注释 + 一个既有 MCP 条目
  const dir = join(h, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'opencode.jsonc'), `{
  "$schema": "x",
  // 用户注释必须保留
  "mcp": {
    "existing": {
      "type": "local",
      "command": ["echo", "hi"],
      "enabled": true
    }
  }
}
`)
}

test('install 幂等插入且保留既有条目与注释', () => {
  const h = home()
  seedConfig(h)
  const r1 = run(['install', '--target', 'opencode'], h)
  assert.equal(r1.status, 0, r1.stderr)
  const text1 = readFileSync(join(h, '.config', 'opencode', 'opencode.jsonc'), 'utf8')
  assert.match(text1, /"grape"\s*:\s*\{/)
  assert.match(text1, /"existing"/)
  assert.match(text1, /用户注释必须保留/)
  assert.ok(existsSync(join(h, '.config', 'opencode', 'skills', 'grape-remote', 'SKILL.md')))

  const r2 = run(['install', '--target', 'opencode'], h)
  assert.equal(r2.status, 0, r2.stderr)
  const text2 = readFileSync(join(h, '.config', 'opencode', 'opencode.jsonc'), 'utf8')
  assert.equal(text2.match(/"grape"\s*:\s*\{/g).length, 1, '重复安装不应产生重复条目')
  assert.match(text2, /"existing"/)
  // 结构合法性：去注释后必须可解析（防匿名大括号/残缺块回归）
  const stripped = (t) => JSON.parse(t.replace(/^\s*\/\/.*$/gm, ''))
  stripped(text1)
  stripped(text2)
})

test('uninstall 移除条目与 skill，保留他人内容', () => {
  const h = home()
  seedConfig(h)
  run(['install', '--target', 'opencode'], h)
  const r = run(['uninstall', '--target', 'opencode'], h)
  assert.equal(r.status, 0, r.stderr)
  const text = readFileSync(join(h, '.config', 'opencode', 'opencode.jsonc'), 'utf8')
  assert.doesNotMatch(text, /"grape"\s*:\s*\{/)
  assert.match(text, /"existing"/)
  assert.ok(!existsSync(join(h, '.config', 'opencode', 'skills', 'grape-remote')))
})

test('install 在无 mcp 块的纯 JSON 配置上自动新建块', () => {
  const h = home()
  const dir = join(h, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: 'deepseek/glm-5.3',
  }, null, 2))
  const r = run(['install', '--target', 'opencode'], h)
  assert.equal(r.status, 0, r.stderr)
  const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.equal(cfg.mcp.grape.type, 'local')
  assert.equal(cfg.model, 'deepseek/glm-5.3')
  // uninstall 后 mcp 块保留（空）且 model 不丢
  run(['uninstall', '--target', 'opencode'], h)
  const after = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.equal(after.model, 'deepseek/glm-5.3')
  assert.equal(after.mcp.grape, undefined)
})

test('doctor 在干净 HOME 下逐项报告', () => {
  const h = home()
  const r = run(['doctor'], h, { GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /node >= 20/)
  assert.match(r.stdout, /GRAPE_BASE_URL/)
})

test('install 升级「grape 为唯一条目」的配置不产生悬挂逗号', () => {
  const h = home()
  const dir = join(h, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({
    model: 'm',
    mcp: { grape: { type: 'local', command: ['node', '/old/path.mjs'], enabled: true, timeout: 600000 } },
  }, null, 2))
  const r = run(['install', '--target', 'opencode'], h)
  assert.equal(r.status, 0, r.stderr)
  const text = readFileSync(join(dir, 'opencode.json'), 'utf8')
  const cfg = JSON.parse(text) // 旧路径升级后必须仍是合法 JSON（悬挂逗号回归）
  assert.match(cfg.mcp.grape.command[1], /grape-kit-mcp\.mjs$/)
})

test('install 升级位于 mcp 块中间的 grape 条目不破坏兄弟条目', () => {
  const h = home()
  const dir = join(h, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({
    model: 'm',
    mcp: {
      before: { type: 'local', command: ['echo', 'before'] },
      grape: { type: 'local', command: ['node', '/old/path.mjs'], enabled: true, timeout: 600000 },
      after: { type: 'local', command: ['echo', 'after'] },
    },
  }, null, 2))
  const r = run(['install', '--target', 'opencode'], h)
  assert.equal(r.status, 0, r.stderr)
  // 回归 P0：中段条目重插后逗号错位 → 非法 JSON
  const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.deepEqual(Object.keys(cfg.mcp).sort(), ['after', 'before', 'grape'])
  assert.deepEqual(cfg.mcp.before.command, ['echo', 'before'])
  assert.deepEqual(cfg.mcp.after.command, ['echo', 'after'])
  assert.match(cfg.mcp.grape.command[1], /grape-kit-mcp\.mjs$/)
})

/* ---------- Issue #4：doctor 版本更新检查 ---------- */

const PKG_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const UPDATE_CACHE = (h) => join(h, '.grape', 'grape-kit-update-check.json')

function seedUpdateCache(h, latest, notified) {
  mkdirSync(join(h, '.grape'), { recursive: true })
  const data = { checkedAt: Date.now(), latest }
  if (notified !== undefined) data.notified = notified
  writeFileSync(UPDATE_CACHE(h), JSON.stringify(data))
}

test('doctor 在本地版本落后时输出升级提示与更新命令', () => {
  const h = home()
  seedUpdateCache(h, '9.9.9')
  const r = run(['doctor'], h)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[!!\] 版本更新: 有新版本 \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? → 9\.9\.9/)
  assert.match(r.stdout, /npm i -g @grape-dev\/grape-kit/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 已是最新版本时不提示升级', () => {
  const h = home()
  seedUpdateCache(h, PKG_VERSION)
  const r = run(['doctor'], h)
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /有新版本/)
  assert.match(r.stdout, /\[ok\] 版本更新: ok（已是最新/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 在 GRAPE_KIT_NO_UPDATE_CHECK=1 别名开关下静默', () => {
  const h = home()
  seedUpdateCache(h, '9.9.9')
  const r = run(['doctor'], h, { GRAPE_KIT_NO_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /有新版本/)
  assert.match(r.stdout, /\[ok\] 版本更新: ok（提示已关闭/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 在 GRAPE_KIT_SKIP_UPDATE_CHECK=1 下静默', () => {
  const h = home()
  seedUpdateCache(h, '9.9.9')
  const r = run(['doctor'], h, { GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /有新版本/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 24h 缓存内同一新版本不重复打扰', () => {
  const h = home()
  seedUpdateCache(h, '9.9.9')
  const first = run(['doctor'], h)
  assert.match(first.stdout, /有新版本/)
  const second = run(['doctor'], h)
  assert.doesNotMatch(second.stdout, /有新版本/)
  assert.match(second.stdout, /\[ok\] 版本更新: ok（已提示过 9\.9\.9/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 对已被 MCP 消费过的提示显示「已提示过」而非「已是最新」', () => {
  const h = home()
  // 模拟 MCP 先启动并消费提示：notified 已等于 latest
  seedUpdateCache(h, '9.9.9', '9.9.9')
  const r = run(['doctor'], h)
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /已是最新/)
  assert.match(r.stdout, /\[ok\] 版本更新: ok（已提示过 9\.9\.9/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 在检测不可用时明确提示，不冒充「已是最新」', () => {
  const h = home()
  seedUpdateCache(h, '')
  const r = run(['doctor'], h)
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /已是最新/)
  assert.match(r.stdout, /\[ok\] 版本更新: ok（检测不可用/)
  rmSync(h, { recursive: true, force: true })
})

test('doctor 升级提示与 MCP 共用文案：两个等价开关都列出', () => {
  const h = home()
  seedUpdateCache(h, '9.9.9')
  const r = run(['doctor'], h)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /GRAPE_KIT_SKIP_UPDATE_CHECK=1 或 GRAPE_KIT_NO_UPDATE_CHECK=1 关闭提醒/)
  rmSync(h, { recursive: true, force: true })
})

/* ── Issue #17：doctor base_url 双通道（env + 文件），消除假阳性 FAIL ── */

test('Issue #17 仅 ~/.grape/config.json 配 base_url 时 doctor PASS 标注文件通道且探针照常执行', () => {
  const h = home()
  mkdirSync(join(h, '.grape'), { recursive: true })
  writeFileSync(join(h, '.grape', 'config.json'), JSON.stringify({ token: 'grape_file', base_url: 'http://127.0.0.1:9' }))
  const r = run(['doctor', '--probe'], h, {
    GRAPE_KIT_SKIP_UPDATE_CHECK: '1', GRAPE_BASE_URL: '', GRAPE_AUTH_FILE: '',
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[ok\] GRAPE_BASE_URL: .*文件通道/, '文件通道必须 PASS 并标注来源')
  assert.match(r.stdout, /契约连通性/, '解析到地址后探针必须执行（不再依赖 env）')
})

/* ── Issue #20：auth init 单入口 + doctor 完整优先级视图 ── */

const cleanCredEnv = {
  GRAPE_AUTH_FILE: '', GRAPE_BASE_URL: '', GRAPE_API_TOKEN: '', GRAPE_API_TOKEN_ONCE: '',
}

test('Issue #20 auth init 写入 GRAPE_HOME/config.json（权限 600）并打印 env 通道命令', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_fake_init', '--base-url', 'https://self.example'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.equal(r.status, 0, r.stderr)
  const cfgPath = join(grapeHome, 'config.json')
  assert.ok(existsSync(cfgPath), `应写入 ${cfgPath}`)
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  assert.equal(cfg.token, 'grape_fake_init')
  assert.equal(cfg.base_url, 'https://self.example')
  // 权限位断言按平台分流（QA P2.8）：win32 无 600 权限位，chmod 为 no-op
  if (process.platform !== 'win32') {
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600, '凭据文件权限应为 600')
  }
  // env 通道指引按平台分流：POSIX 打印 export，Windows 打印 setx（并提示需重启宿主）
  if (process.platform === 'win32') {
    assert.match(r.stdout, /setx GRAPE_API_TOKEN "/, 'Windows 应打印 setx VAR "value" 空格分隔语法')
    assert.doesNotMatch(r.stdout, /setx GRAPE_API_TOKEN=/, 'Windows setx 不得套用 POSIX 的 = 语法')
    assert.match(r.stdout, /重启/, 'setx 只对新进程生效，应提示重启')
  } else {
    assert.match(r.stdout, /export GRAPE_API_TOKEN=/, 'POSIX 应打印 export 设置命令')
  }
  assert.match(r.stdout, /GRAPE_BASE_URL/)
  assert.match(r.stdout, /GRAPE_API_TOKEN_ONCE[\s\S]*GRAPE_API_TOKEN[\s\S]*(GRAPE_AUTH_FILE|config\.json)/, '应说明优先级链')
})

test('#104 auth init 缺省落盘默认 base_url https://www.grapedev.cn/ 并回读通过', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_fake_default'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.equal(r.status, 0, r.stderr)
  const cfgPath = join(grapeHome, 'config.json')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  assert.equal(cfg.token, 'grape_fake_default')
  assert.equal(cfg.base_url, 'https://www.grapedev.cn/', '缺省 --base-url 必须写入带尾斜杠默认地址')
  const d = run(['doctor'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(d.status, 0, d.stderr)
  assert.match(d.stdout, /https:\/\/www\.grapedev\.cn\uFF1B\u6765\u6e90=\u6587\u4ef6\u901a\u9053/, 'doctor 展示归一化后的默认地址并标注文件通道来源')
})

test('#104 旧配置缺 base_url：运行时按默认解析、doctor 显示默认来源且不改写用户文件', () => {
  const h = home()
  mkdirSync(join(h, '.grape'), { recursive: true })
  const cfgPath = join(h, '.grape', 'config.json')
  const original = JSON.stringify({ token: 'grape_old_no_base' })
  writeFileSync(cfgPath, original)
  const r = run(['doctor'], h, {
    ...cleanCredEnv, GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[ok\] GRAPE_BASE_URL:.*https:\/\/www\.grapedev\.cn\/\uFF1B\u6765\u6e90=\u9ed8\u8ba4/, '缺 base_url 的旧配置应显示默认来源')
  assert.equal(readFileSync(cfgPath, 'utf8'), original, '不得主动改写用户已有配置文件')
})

test('#104 auth init 拒绝非 http(s) 平台地址且不落盘', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_fake_bad_base', '--base-url', 'ftp://self.example'], h,
    { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.notEqual(r.status, 0, '非 http(s) 前缀应被拒绝')
  assert.ok(!existsSync(join(grapeHome, 'config.json')), '拒绝时不得写入文件通道')
})

test('Issue #20 auth init 拒绝非 grape_ 前缀 token 且不落盘', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'tko_nope'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.notEqual(r.status, 0, '非 grape_ 前缀用户凭据应被拒绝')
  const out = `${r.stderr}${r.stdout}`
  assert.match(out, /grape_/)
  assert.ok(!out.includes('tko_nope'), '错误消息不得回显 token 本体')
  assert.ok(!out.includes('tko_no'), '错误消息不得回显 slice(0,6) 前缀')
  assert.ok(out.includes('*******'), '错误消息应只呈现固定 *******')
  assert.ok(!existsSync(join(grapeHome, 'config.json')), '拒绝时不得写入文件通道')
})

/* ── QA 复审（合入后 dev 基线）AC2/可疑3：auth init 冲突检测 + 非 TTY token 掩码 ── */

test('QA#AC2 auth init 检测旧 env 凭据冲突：警告 env 覆盖文件通道并给出处置指引', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_new_secret', '--base-url', 'https://new.example'], h,
    { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_API_TOKEN: 'grape_env_old' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /冲突|不一致/, '应提示双通道冲突')
  assert.match(r.stdout, /env.*优先|优先级|被更高优先级/, '应说明 env 优先级高于文件通道')
  assert.match(r.stdout, /--clean-global|删除.*环境变量|重启/, '应给出让文件通道生效的处置指引')
  assert.doesNotMatch(r.stdout, /grape_env_old/, '不得回显旧 token')
})

test('QA#AC2 auth init 检测 runtime（GRAPE_API_TOKEN_ONCE）冲突：同样警告', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_new_secret'], h,
    { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_API_TOKEN_ONCE: 'grape_runtime_old' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /冲突|不一致/, 'runtime 档命中同样要提示冲突')
  assert.doesNotMatch(r.stdout, /grape_runtime_old/, '不得回显旧 token')
})

test('QA#可疑3 auth init 非 TTY 输出掩码 token：明文不落 CI 日志（文件通道已写入）', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const r = run(['auth', 'init', '--token', 'grape_fake_init', '--base-url', 'https://self.example'], h,
    { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /grape_fake_init/, '非 TTY 不得把 token 明文打进 stdout')
  assert.doesNotMatch(r.stdout, /grape_\*{2,}/, '不得回显前缀加星的旧掩码形态')
  assert.match(r.stdout, /export GRAPE_API_TOKEN="\*{7}"|setx GRAPE_API_TOKEN "\*{7}"/, 'env 通道应输出固定 ******* 占位命令')
  assert.match(r.stdout, /用刚输入的 Key 替换/, '应说明用刚输入的 Key 替换占位符')
  assert.match(r.stdout, /文件通道/, '应说明 token 已写入文件通道')
  // 文件通道照常写入（掩码只影响回显，不影响落盘目标）
  assert.equal(JSON.parse(readFileSync(join(grapeHome, 'config.json'), 'utf8')).token, 'grape_fake_init')
})

test('#105 auth init TTY/非 TTY 同口径：均只输出 ******* 占位与替换说明（文件通道仍写真实 token）', () => {
  const tokens = ['grape_fake_len_3', 'grape_fake_long_token_value_1234567890']
  for (const [label, runner] of [['non-TTY', run], ['TTY', runTTY]]) {
    for (const tok of tokens) {
      const h = home()
      const grapeHome = join(h, 'grapehome')
      const r = runner(['auth', 'init', '--token', tok, '--base-url', 'https://self.example'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome })
      assert.equal(r.status, 0, `${label}: ${r.stderr}`)
      const out = `${r.stdout}${r.stderr}`
      assert.ok(!out.includes(tok), `${label} 不得回显 token 本体`)
      assert.ok(!out.includes(tok.slice('grape_'.length, 'grape_'.length + 4)), `${label} 不得回显 token 前缀`)
      assert.doesNotMatch(out, /grape_\*{2,}/, `${label} 不得回显旧掩码形态`)
      assert.ok(out.includes('*******'), `${label} 应输出固定占位符`)
      assert.match(out, /export GRAPE_API_TOKEN="\*{7}"|setx GRAPE_API_TOKEN "\*{7}"/, `${label} 应输出占位 env 命令`)
      assert.match(out, /用刚输入的 Key 替换/, `${label} 应说明替换占位符`)
      assert.match(out, /文件通道/, `${label} 应说明 token 已写入文件通道`)
      const written = JSON.parse(readFileSync(join(grapeHome, 'config.json'), 'utf8'))
      assert.equal(written.token, tok, '文件通道仍写真实 token')
    }
  }
})

test('#105 Windows setx 语法为空格分隔（setx VAR "value"），源码/文档不得出现 = 写法', () => {
  const src = readFileSync(SETUP, 'utf8')
  assert.match(src, /setx GRAPE_API_TOKEN "\$\{MASKED_TOKEN\}"/, 'Windows setx 应为 setx GRAPE_API_TOKEN "*******"（空格分隔）')
  assert.doesNotMatch(src, /setx GRAPE_API_TOKEN=/, '不得把 POSIX export 的 = 误套到 setx')
})

/* ── QA 复审（PR #11）P1：auth init 写入目标必须与 resolveCredentials 解析目标一致 ── */

test('QA#P1 auth init 尊重 GRAPE_AUTH_FILE：写入目标=解析目标，一次写入后文件通道即生效', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  const authFile = join(h, 'custom-auth.json')
  // 预置旧凭据：旧实现只写 GRAPE_HOME/config.json，resolveCredentials 读 GRAPE_AUTH_FILE 旧值——单入口不成立
  writeFileSync(authFile, JSON.stringify({ token: 'grape_old_secret', base_url: 'https://old.example' }))
  const r = run(['auth', 'init', '--token', 'grape_new_secret', '--base-url', 'https://new.example'], h,
    { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_AUTH_FILE: authFile })
  assert.equal(r.status, 0, r.stderr)
  const written = JSON.parse(readFileSync(authFile, 'utf8'))
  assert.equal(written.token, 'grape_new_secret', '应写入 GRAPE_AUTH_FILE 指向的文件')
  assert.equal(written.base_url, 'https://new.example')
  assert.ok(!existsSync(join(grapeHome, 'config.json')), 'GRAPE_AUTH_FILE 已设置时不得另写 GRAPE_HOME/config.json')
  // 写入目标与解析目标一致：doctor 生效来源=文件通道 authFile，base_url 取新值（不回显 token）
  const d = run(['doctor'], h, {
    ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_AUTH_FILE: authFile, GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
  })
  assert.equal(d.status, 0, d.stderr)
  assert.match(d.stdout, new RegExp(`当前生效凭据来源[^\\n]*文件 ${authFile}`), '生效凭据来源应命中 GRAPE_AUTH_FILE')
  assert.match(d.stdout, /https:\/\/new\.example/, '生效 base_url 应为新写入值')
})

test('Issue #106 auth init 写 JSON 时保留既有 base_url（未传 --base-url 不重置）', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  mkdirSync(grapeHome, { recursive: true })
  writeFileSync(join(grapeHome, 'config.json'), JSON.stringify({ token: 'grape_old_secret', base_url: 'https://keep.example' }))
  const r = run(['auth', 'init', '--token', 'grape_new_secret'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome })
  assert.equal(r.status, 0, r.stderr)
  const cfg = JSON.parse(readFileSync(join(grapeHome, 'config.json'), 'utf8'))
  assert.equal(cfg.token, 'grape_new_secret')
  assert.equal(cfg.base_url, 'https://keep.example', '既有 base_url 必须保留')

  // 纯文本文件通道被 auth init 转成 JSON 后仍带 base_url（有值时保留，无值时默认实例）
  const plainFile = join(h, 'plain-auth.txt')
  writeFileSync(plainFile, 'grape_plain_old\n')
  const r2 = run(['auth', 'init', '--token', 'grape_new_secret'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_AUTH_FILE: plainFile })
  assert.equal(r2.status, 0, r2.stderr)
  const cfg2 = JSON.parse(readFileSync(plainFile, 'utf8'))
  assert.equal(cfg2.token, 'grape_new_secret')
  assert.match(String(cfg2.base_url), /^https?:\/\//)
})

test('Issue #20 doctor 展示 runtime > env > file 完整优先级链且不回显 token', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  mkdirSync(grapeHome, { recursive: true })
  writeFileSync(join(grapeHome, 'config.json'), JSON.stringify({ token: 'grape_file_secret', base_url: 'https://file.example' }))
  const r = run(['doctor'], h, {
    ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_API_TOKEN: 'grape_env_secret', GRAPE_BASE_URL: 'https://env.example',
    GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /凭据优先级[^\n]*runtime/, '应列出 runtime 档')
  assert.match(r.stdout, /凭据优先级[^\n]*env/, '应列出 env 档')
  assert.match(r.stdout, /凭据优先级[^\n]*file/, '应列出 file 档')
  assert.doesNotMatch(r.stdout, /grape_env_secret|grape_file_secret/, '不得回显 token')
})

/* ── QA 复审（PR #11）P1：doctor 解析失败不得把文件内容透传进输出 ── */

test('QA#P1 doctor 文件通道解析失败：报错固定为「解析失败」，不回显 JSON.parse 携带的文件原文片段', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  mkdirSync(grapeHome, { recursive: true })
  // 多行非 JSON 坏文件：#106 起单行纯 token 是受支持形态，坏文件改用 JSON 前缀+多行触发解析失败
  // JSON.parse 的 e.message 会带出原文，凭据片段不得由此进入 doctor 输出
  writeFileSync(join(grapeHome, 'config.json'), '{"token":"tk_9leaked_fragment_not_json"\nnot-json\n')
  const r = run(['doctor'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, '解析失败按未配置处理，doctor 不非零退出', r.stderr)
  const out = `${r.stdout}${r.stderr}`
  assert.match(out, /解析失败/, '应提示解析失败')
  assert.doesNotMatch(out, /tk_9leaked/, '不得回显文件内容片段')
})

/* ── QA 复审（PR #11）硬违规 1：未命中档不得渲染成 [ok]，双打印回归 ── */

test('QA#硬违规1 doctor 优先级视图：未命中/被覆盖档渲染 [--] 信息行，只有命中档给 [ok]', () => {
  // 场景 1：env 命中——① runtime 未命中、③ file 未命中，只有 ② env 是 [ok]
  const h = home()
  const r = run(['doctor'], h, {
    ...cleanCredEnv, GRAPE_HOME: join(h, 'grapehome'), GRAPE_API_TOKEN: 'grape_env_secret',
    GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
  })
  assert.equal(r.status, 0, r.stderr)
  const prio = r.stdout.split('\n').filter((l) => l.includes('凭据优先级'))
  assert.equal(prio.length, 3, `应有三行优先级，实际:\n${r.stdout}`)
  assert.match(prio[0], /^\s*\[--\]/, `runtime 未命中应为信息行，实际: ${prio[0]}`)
  assert.doesNotMatch(prio[0], /\[ok\]/, '未命中档不得渲染 [ok]')
  assert.match(prio[1], /\[ok\].*命中/, `env 命中档应为 [ok]，实际: ${prio[1]}`)
  assert.match(prio[2], /^\s*\[--\]/, `file 未命中应为信息行，实际: ${prio[2]}`)

  // 场景 2：全部未命中——三行都不是 [ok]；凭据 FAIL 行保持既有 [!!] 约定
  const h2 = home()
  const r2 = run(['doctor'], h2, { ...cleanCredEnv, GRAPE_HOME: join(h2, 'grapehome'), GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r2.status, 0, r2.stderr)
  const prio2 = r2.stdout.split('\n').filter((l) => l.includes('凭据优先级'))
  assert.equal(prio2.length, 3)
  for (const l of prio2) assert.doesNotMatch(l, /\[ok\]/, `未命中档不得渲染 [ok]: ${l}`)
  assert.match(r2.stdout, /\[!!\] GRAPE_API_TOKEN/, '真实 FAIL 仍按既有约定渲染 [!!]')
})

test('QA#硬违规1 doctor 优先级视图：file 命中档 [ok] 且 GRAPE_API_TOKEN 行随文件通道转 ok', () => {
  const h = home()
  const grapeHome = join(h, 'grapehome')
  mkdirSync(grapeHome, { recursive: true })
  writeFileSync(join(grapeHome, 'config.json'), JSON.stringify({ token: 'grape_file_secret', base_url: 'https://file.example' }))
  const r = run(['doctor'], h, { ...cleanCredEnv, GRAPE_HOME: grapeHome, GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, r.stderr)
  const prio = r.stdout.split('\n').filter((l) => l.includes('凭据优先级'))
  assert.match(prio[2], /\[ok\].*命中，当前生效/, `file 命中档应 [ok]，实际: ${prio[2]}`)
  assert.match(r.stdout, /\[ok\] GRAPE_API_TOKEN: ok（文件通道/, '文件通道有效时 GRAPE_API_TOKEN 行应为 ok')
})

test('QA doctor --target opencode 检查项只打印一次（双打印回归）', () => {
  const h = home()
  const r = run(['doctor', '--target', 'opencode'], h, { GRAPE_KIT_SKIP_UPDATE_CHECK: '1' })
  assert.equal(r.status, 0, r.stderr)
  const occurrences = r.stdout.split('\n').filter((l) => l.includes('node >= 20')).length
  assert.equal(occurrences, 1, `同一检查项只允许出现一次，实际出现 ${occurrences} 次:\n${r.stdout}`)
})

/* ── QA 复审（合入后 dev 基线）可疑项 1：runtime-only 时凭据行不得 [!!] ── */

test('QA#可疑1 doctor runtime-only（仅 GRAPE_API_TOKEN_ONCE）：凭据检查行无 [!!]，GRAPE_API_TOKEN 为 [--] 信息行', () => {
  const h = home()
  const r = run(['doctor'], h, {
    ...cleanCredEnv, GRAPE_HOME: join(h, 'grapehome'), GRAPE_API_TOKEN_ONCE: 'grape_once_secret',
    GRAPE_KIT_SKIP_UPDATE_CHECK: '1',
  })
  assert.equal(r.status, 0, r.stderr)
  for (const l of r.stdout.split('\n').filter((x) => x.includes('GRAPE_API_TOKEN'))) {
    assert.doesNotMatch(l, /\[!!\]/, `runtime 凭据已命中，凭据行不得 [!!]（与「没有 [!!] 即就绪」矛盾）: ${l}`)
  }
  assert.match(r.stdout, /\[--\] GRAPE_API_TOKEN:/, 'GRAPE_API_TOKEN 行应渲染 [--] 信息行（runtime 档覆盖，不影响使用）')
  assert.match(r.stdout, /\[ok\][^\n]*一次性 env GRAPE_API_TOKEN_ONCE/, 'runtime 命中档保持 [ok]')
  assert.doesNotMatch(r.stdout, /grape_once_secret/, '不得回显 token')
})
