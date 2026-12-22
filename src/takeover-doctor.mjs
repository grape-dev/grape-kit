/**
 * Issue #84 · 接管前自检（`doctor --takeover` / `grape_takeover_doctor`）。
 *
 * 定位：一次接管全过程的环境/凭据摩擦点前置检查，**只读、零网络、零写盘**；
 * MCP 侧工具与安装器 CLI 复用同一份检查口径（同一 `runTakeoverDoctor`）。
 *
 * 六类检查（`TAKEOVER_CHECK_IDS`）：
 *   git-on-path         MCP/CLI 进程 PATH 里 `git` 是否可用（ENOENT 归为可修复项）
 *   credential-helper   git credential.helper / GCM 探测（Windows GCM 可能无回显挂起）
 *   token-file          token 路径（GRAPE_AUTH_FILE vs 工作区默认）与 JSON `{token, base_url}` 解析
 *   session-credential  MCP 会话凭据四态：命中 / 已落盘未指向 warn / 文件解析失败 / 未开始接管 unknown
 *   runtime-env         node 版本、工作区可写性、win32 Git Bash/MSYS、git 工作区排除提示
 *   token-perm          POSIX 0600 校验（win32 以 ACL 说明降级 warn，不误报 FAIL）
 *
 * 每项返回 `{ id, status: 'ok'|'warn'|'fail'|'unknown', detail, repair }`；`repair` 为空串表示无需动作，
 * 否则必须是可直接复制执行的命令 / 明确步骤。检查失败 **不阻断接管**（调用方只告警并给替代路径）。
 *
 * 依赖全部可注入（`env` / `platform` / `cwd` / `runGit` / `writeProbe` / `nodeVersion` / `readFile`），
 * 以便在 POSIX 实机上复跑 win32 口径与 git 缺失路径，不靠真实环境凑用例。
 */
import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TAKEOVER_TOKEN_FILENAME } from './skill-materialize.mjs'
// Issue #84 QA P1：凭据/路径口径单源——分类与文件通道解析一律复用 src/api.mjs 运行时原语，
// 预检不得自写一套判据（分叉即制造「运行时可用、预检判缺失」的假 FAIL）。
import { credentialClass, resolveSessionCredentials } from './api.mjs'

export const TAKEOVER_CHECK_IDS = [
  'git-on-path',
  'credential-helper',
  'token-file',
  'session-credential',
  'runtime-env',
  'token-perm',
]

/** 会话级凭据分类走 api.mjs 的 credentialClass 单源；这里只留本检查自用的路径/helper 形态。 */
const WIN_ABS_RE = /^[A-Za-z]:[\\/]/
const GCM_HELPER_RE = /manager|gcm|manager-core|store/i

const maskToken = (token) => {
  const s = String(token ?? '')
  if (!s) return ''
  return s.length <= 6 ? '****' : `${s.slice(0, 2)}****${s.slice(-2)}`
}

const isSessionToken = (token) => credentialClass(token) === 'session'

/**
 * 接管 token 路径单一解析入口（Windows 路径统一）：
 * `GRAPE_AUTH_FILE`（含 `{{CWD}}` 占位符）优先、原样保留（含盘符/MSYS 形态）；
 * 缺省为 `<workspace>/TAKEOVER_TOKEN_FILENAME`，win32 形态工作区用反斜杠拼接。
 * @returns {{path: string, source: 'env:GRAPE_AUTH_FILE'|'default', explicit: boolean}}
 */
export function resolveTakeoverTokenPath({ env = {}, workspace = '' } = {}) {
  const dir = String(workspace || process.cwd()).trim().replace(/[\\/]+$/, '') || '.'
  const raw = String(env.GRAPE_AUTH_FILE ?? '').trim()
  if (raw) {
    return { path: raw.replaceAll('{{CWD}}', dir), source: 'env:GRAPE_AUTH_FILE', explicit: true }
  }
  const winStyle = WIN_ABS_RE.test(dir) || dir.includes('\\')
  return {
    path: winStyle ? `${dir}\\${TAKEOVER_TOKEN_FILENAME}` : join(dir, TAKEOVER_TOKEN_FILENAME),
    source: 'default',
    explicit: false,
  }
}

/**
 * auth 文件解析（token 读取口径单源，与运行时/脚本同一契约）：
 * - `{token, base_url}` JSON → 只取 `token` 字段（**禁止把整段 JSON 当 Bearer**）；
 * - 纯 token 文本 → **运行时不支持**（api.mjs / _lib.mjs 的文件通道只 JSON.parse），
 *   这里只为给出可执行修复（改写成 JSON），不返回可用 token，预检不得单独宣称「运行时仍读取」；
 * - JSON 缺 token 字段 / JSON 解析失败 / 空文件 → `error` 非空，由调用方判 fail。
 * 返回值**不含**明文以外的任何加工，调用方负责掩码后再渲染。
 */
export function parseAuthFileText(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (!raw) return { token: '', baseUrl: '', form: 'empty', error: 'auth 文件为空' }
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw)
      const token = String(obj?.token ?? '').trim()
      if (!token) {
        return { token: '', baseUrl: '', form: 'json', error: 'auth 文件是 JSON 但缺 token 字段（禁止把整段 JSON 当 Bearer）' }
      }
      return { token, baseUrl: String(obj?.base_url ?? obj?.baseUrl ?? '').trim(), form: 'json', error: '' }
    } catch {
      return { token: '', baseUrl: '', form: 'json', error: 'auth 文件 JSON 解析失败（内容不回显）' }
    }
  }
  const first = raw.split(/\r?\n/)[0].trim()
  if (/^[A-Za-z0-9._~+/=-]+$/.test(first)) {
    return {
      token: '',
      baseUrl: '',
      form: 'text',
      error: 'auth 文件是纯 token 文本，运行时文件通道只读 {token, base_url} JSON（纯文本读不到 token）',
    }
  }
  return { token: '', baseUrl: '', form: 'unknown', error: 'auth 文件既不是 JSON 也不是纯 token 文本' }
}

/** 默认探针目录：工作区不存在时退回本进程 cwd / 临时目录（ghost 工作区不能当 cwd）。 */
const defaultProbeDir = () => (existsSync(process.cwd()) ? process.cwd() : tmpdir())

const defaultRunGit = (args, cwd) => {
  // QA 第 2 轮 R2：spawnSync 遇到不存在的 cwd 会先报 cwd ENOENT，把「git 缺失」算到本机 git 头上；
  // 探针一律在真实存在的目录执行，cwd 缺失由调用方在 detail 里显式标注。
  const dir = existsSync(String(cwd ?? '')) ? cwd : defaultProbeDir()
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 10_000 })
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), error: r.error?.code ? String(r.error.code) : '' }
}

const defaultWriteProbe = (dir) => {
  accessSync(dir, constants.W_OK)
}

const pathInside = (root, target) => {
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const r = norm(root)
  const t = norm(target)
  return Boolean(r) && (t === r || t.startsWith(`${r}/`))
}

const check = (id, status, detail, repair = '') => ({ id, status, detail: String(detail ?? ''), repair: repair ? String(repair) : '' })

/**
 * 运行全部接管前检查（只读）。
 * @param {{env?: object, platform?: string, cwd?: string, runGit?: Function, writeProbe?: Function,
 *          nodeVersion?: string, readFile?: Function}} [options]
 * @returns {{checks: Array<{id:string,status:string,detail:string,repair:string}>,
 *            summary: {ok:number,warn:number,fail:number,unknown:number},
 *            verdict: 'ok'|'warn'|'fail', workspace: string}}
 */
export function runTakeoverDoctor(options = {}) {
  const opts = options || {}
  const env = opts.env || process.env
  const platform = String(opts.platform || process.platform)
  const cwd = String(opts.cwd || process.cwd())
  const runGit = typeof opts.runGit === 'function' ? opts.runGit : defaultRunGit
  const writeProbe = typeof opts.writeProbe === 'function' ? opts.writeProbe : defaultWriteProbe
  const nodeVersion = String(opts.nodeVersion || process.versions.node)
  const readFile = typeof opts.readFile === 'function' ? opts.readFile : (p) => readFileSync(p, 'utf8')

  const checks = []

  /* 1. git-on-path（R2：探针 cwd 必须真实存在——ghost 工作区先报 cwd ENOENT 会误判「本机没装 git」） */
  const cwdExists = existsSync(cwd)
  const gitCwd = cwdExists ? cwd : defaultProbeDir()
  let gitAvailable = false
  let gitDetail = ''
  try {
    const r = runGit(['--version'], gitCwd)
    gitAvailable = r && r.status === 0 && /git version/i.test(String(r.stdout || ''))
    const probeNote = cwdExists ? '' : `；工作区 ${cwd} 不存在，探针改在 ${gitCwd} 执行（不代表 git 缺失）`
    gitDetail = gitAvailable ? `${String(r.stdout).trim()}${probeNote}` : `git 不可用（${r?.error || `exit ${r?.status}`}${r?.stderr ? `：${String(r.stderr).trim().slice(0, 160)}` : ''}）`
  } catch (e) {
    gitDetail = `git 不可用（${e?.code || e?.message || e}）`
  }
  checks.push(gitAvailable
    ? check('git-on-path', 'ok', gitDetail)
    : check('git-on-path', 'fail', gitDetail,
      '安装 git 并把其 bin 目录加入宿主进程的 PATH，重启宿主后重开接管；Windows 用 Git for Windows，Linux: sudo apt install git，macOS: brew install git'))

  /* 2. credential-helper（git 不可用时 unknown，不瞎猜） */
  if (!gitAvailable) {
    checks.push(check('credential-helper', 'unknown', 'git 不可用，无法读取 credential.helper', '先修好 git-on-path 再复检'))
  } else {
    let helper = ''
    let gitErr = ''
    try {
      const r = runGit(['config', '--get-all', 'credential.helper'], gitCwd)
      // exit 1 且无输出 = 未配置该键（git config 的正常空结果），不是读取失败
      if (r && r.status === 0) helper = String(r.stdout || '').trim()
      else if (!r || r.status !== 1) gitErr = `exit ${r?.status}`
    } catch (e) {
      gitErr = e?.code || e?.message || String(e)
    }
    if (gitErr && !helper) {
      checks.push(check('credential-helper', 'unknown', `git config 读取失败（${gitErr}），无法判定 credential helper`, 'git 可用后重跑 doctor --takeover'))
    } else if (helper && GCM_HELPER_RE.test(helper)) {
      const win = platform === 'win32'
      checks.push(check('credential-helper', 'warn',
        `检测到 credential.helper=${helper}（${win ? 'Windows GCM 首次 push 可能无回显挂起' : '会接管系统凭据存储，接管脚本不依赖它'}）`,
        'git config --local credential.helper ""；再用 GIT_ASKPASS（grape_git_credential 换券后会写入 0700 askpass）完成 push'))
    } else if (helper) {
      checks.push(check('credential-helper', 'warn', `credential.helper=${helper}（接管脚本不依赖它；如 push 弹窗/挂起可先清空）`,
        'git config --local credential.helper ""（仅本仓；不改全局配置）'))
    } else {
      checks.push(check('credential-helper', 'ok', '未配置 credential.helper（push 走 GIT_ASKPASS / 换券通道）'))
    }
  }

  /* 3. token-file（QA P1：越界只降级 warn，照常解析——运行时能读该文件，跳过解析即假 FAIL） */
  const tokenPath = resolveTakeoverTokenPath({ env, workspace: cwd })
  const outsideWorkspace = Boolean(tokenPath.explicit) && !pathInside(cwd, tokenPath.path)
  let fileToken = ''
  let fileParseError = ''
  if (!existsSync(tokenPath.path)) {
    checks.push(check('token-file', 'warn', `未找到 token 文件（${tokenPath.path}）`,
      'export GRAPE_AUTH_FILE=<token 文件路径>（JSON {"token":"tko_…","base_url":"https://…"}）；或先 grape_takeover_start 落盘，再复检'))
  } else {
    try {
      const parsed = parseAuthFileText(readFile(tokenPath.path))
      if (parsed.error) {
        fileParseError = parsed.error
        const where = outsideWorkspace ? `${tokenPath.path}（工作区之外，但 GRAPE_AUTH_FILE 指向它）` : tokenPath.path
        // 纯 token 文本 / 非法 JSON 都不给可用 token：运行时与随包脚本只读 JSON，预检不得宣称「运行时仍读取」
        const repair = parsed.form === 'text'
          ? `把 ${tokenPath.path} 改写成 {"token":"tko_…","base_url":"https://…"}（纯 token 文本运行时读不到 token），或用 grape_takeover_start 重新落盘`
          : '用 grape_takeover_start 重新落盘 auth 文件，或手写 {"token":"tko_…","base_url":"https://…"}（只取 token 字段，不要填整段 JSON）'
        checks.push(check('token-file', 'fail', `${where}：${parsed.error}`, repair))
      } else {
        fileToken = parsed.token
        const consistency = `；脚本与检查同口径：从 GRAPE_AUTH_FILE 解析 token 字段，不按脚本目录（${join(cwd, '.grape-takeover-scripts')}）相对拼接`
        if (outsideWorkspace) {
          checks.push(check('token-file', 'warn',
            `JSON 取 token 字段（${tokenPath.path}；工作区之外，但 GRAPE_AUTH_FILE 指向它，运行时仍读取；明文不回显）${consistency}`,
            `可沿用该路径（保留 GRAPE_AUTH_FILE=${tokenPath.path}）；也可 export GRAPE_AUTH_FILE=${join(cwd, TAKEOVER_TOKEN_FILENAME)} 或重新 grape_takeover_start 落盘到工作区`))
        } else {
          checks.push(check('token-file', 'ok',
            `JSON 取 token 字段（${tokenPath.path}${parsed.baseUrl ? `；base_url=${parsed.baseUrl}` : ''}；明文不回显）${consistency}`))
        }
      }
    } catch (e) {
      fileParseError = String(e?.code || e?.message || e)
      checks.push(check('token-file', 'fail', `${tokenPath.path} 读取失败（${fileParseError}）`,
        '确认文件存在且当前用户可读；或重新 grape_takeover_start 落盘'))
    }
  }

  /* 4. session-credential（四态：命中 / 已落盘未指向 warn / 文件解析失败 fail / 未开始接管 unknown）
   * 判据单源：先问运行时 resolveSessionCredentials（与 src/api.mjs 完全同一口径）。
   * R1：命中优先——env 是用户级但 GRAPE_AUTH_FILE 有 tko_ 时运行时走文件通道可用，
   * 先判 direct 错类会把它短路成假 FAIL；只有 resolved 为空时才判「env 有值但错类」。 */
  const direct = String(env.GRAPE_SESSION_TOKEN ?? '').trim()
  const resolved = resolveSessionCredentials(env)
  if (resolved.token) {
    const viaEnv = resolved.source === 'env:GRAPE_SESSION_TOKEN'
    checks.push(check('session-credential', 'ok', viaEnv
      ? `命中（env:GRAPE_SESSION_TOKEN ${maskToken(resolved.token)}；会话级 tko_/tk_）`
      : `命中（文件通道 ${resolved.source}；${maskToken(resolved.token)}）`))
  } else if (direct) {
    checks.push(check('session-credential', 'fail',
      `env.GRAPE_SESSION_TOKEN 不是会话级凭据（${maskToken(direct)}），且文件通道未给出会话级 token，接管端点（progress/request-finish）会返回 required_auth`,
      '用 grape_takeover_start 取得 tko_ 并 export GRAPE_SESSION_TOKEN=<tko_…>（或让 GRAPE_AUTH_FILE 指向落盘的 .grape-takeover-token）'))
  } else if (fileToken && isSessionToken(fileToken)) {
    checks.push(check('session-credential', 'warn',
      `接管凭据已落盘但当前进程未指向（${tokenPath.path}；${maskToken(fileToken)}），本进程直接调用会话端点仍会 required_auth`,
      `export GRAPE_AUTH_FILE=${tokenPath.path}（或 export GRAPE_SESSION_TOKEN=<tko_…>）后重启宿主；脚本/预检按同一文件解析`))
  } else if (fileToken) {
    checks.push(check('session-credential', 'fail',
      `文件通道 GRAPE_AUTH_FILE=${tokenPath.path} 里是用户级凭据（${maskToken(fileToken)}），接管端点会返回 required_auth`,
      '会话级端点要 tko_：用 grape_takeover_start 取得接管凭据后重写 GRAPE_AUTH_FILE（用户级 grape_ 只用于 finish/abort）'))
  } else if (fileParseError) {
    checks.push(check('session-credential', 'fail',
      `未命中：token 文件解析失败（${tokenPath.path}），无法取得会话凭据`,
      '用 grape_takeover_start 重新落盘 auth 文件（JSON {"token":"tko_…"}），或手写该文件后重跑 doctor --takeover'))
  } else {
    // 非接管场景（全新机器 / 尚未开始接管）不判 FAIL：这不代表环境有故障
    checks.push(check('session-credential', 'unknown',
      '未命中：env.GRAPE_SESSION_TOKEN 未设置，且无接管 token 文件——当前不在接管会话内',
      '需要接管时先 grape_takeover_start（会取得 tko_ 并落盘 .grape-takeover-token），或 export GRAPE_SESSION_TOKEN=<tko_…>'))
  }

  /* 5. runtime-env */
  const major = Number(String(nodeVersion).split('.')[0])
  const workspaceExists = cwdExists
  let writable = true
  let writeError = ''
  try {
    if (workspaceExists) writeProbe(cwd)
  } catch (e) {
    writable = false
    writeError = e?.code || e?.message || String(e)
  }
  const isGitDir = existsSync(join(cwd, '.git'))
  const msys = platform === 'win32' && (String(env.MSYSTEM || '').trim() || /[\\/]Git[\\/]/i.test(String(env.PATH || env.Path || '')))
  // GUI/CLI 形态判别（Spec 运行环境一项）：从宿主注入的 shell 线索判定，判不出即明说
  const hostForm = platform === 'win32'
    ? (msys ? 'Git Bash/MSYS（CLI）' : (String(env.PSModulePath || '').trim() ? 'PowerShell（GUI/终端）' : 'Windows 控制台（GUI）'))
    : (/bash|zsh|sh$/.test(String(env.SHELL || '')) ? `${String(env.SHELL).split('/').pop()}（CLI）` : 'POSIX（未检出交互 shell，可能为 GUI 启动）')
  if (!Number.isFinite(major) || major < 20) {
    checks.push(check('runtime-env', 'fail', `node ${nodeVersion} < 20（接管脚本与 MCP server 要求 Node >= 20）`,
      '升级 Node 到 20+（nvm install 20 && nvm use 20），重启宿主后重开接管'))
  } else if (!workspaceExists) {
    // QA P5：工作区不存在时跳过 writeProbe 会误报 ok——这里判 unknown（不猜可写性）
    checks.push(check('runtime-env', 'unknown', `工作区不存在（${cwd}），无法验证可写性`,
      '传本机已存在的绝对路径 `grape_takeover_start workspace=<路径>` 后重跑；云端 cwd_hint 在本机不存在时必须显式传 workspace'))
  } else if (!writable) {
    checks.push(check('runtime-env', 'fail', `工作区不可写（${cwd}：${writeError}）`,
      `换一个当前用户可写的工作区并传 workspace=<可写路径> 给 grape_takeover_start；或修正目录权限`))
  } else if (platform === 'win32' && !msys) {
    checks.push(check('runtime-env', 'warn', `win32 未检出 Git Bash/MSYS 环境（${hostForm}，MSYSTEM 为空，node ${nodeVersion}）`,
      '在 Git Bash（安装 Git for Windows）或 WSL 中执行接管脚本；PowerShell 下 .sh 脚本无法直接运行'))
  } else if (isGitDir) {
    checks.push(check('runtime-env', 'warn', `node ${nodeVersion} · ${platform} · ${hostForm} · 工作区位于 git 仓库（凭据/脚本需排除，takeover_start 会写 .git/info/exclude）`,
      '若 git 排除无法确认（已跟踪凭据路径会 fail-closed），改用非 git 安全目录并传 workspace=<路径>'))
  } else {
    checks.push(check('runtime-env', 'ok', `node ${nodeVersion} · ${platform} · ${hostForm} · 工作区可写（${cwd}）`))
  }

  /* 6. token-perm */
  if (!existsSync(tokenPath.path)) {
    checks.push(check('token-perm', 'unknown', 'token 文件尚未落盘，接管后再检', '接管后重跑 doctor --takeover，确认权限为 0600'))
  } else if (platform === 'win32') {
    checks.push(check('token-perm', 'warn', 'win32 无 POSIX 权限位，0600 校验不适用（以 ACL 说明替代）',
      `icacls "${tokenPath.path}" /inheritance:r /grant:r "%USERNAME%:F"（仅当前用户可读写）`))
  } else {
    try {
      const mode = statSync(tokenPath.path).mode & 0o777
      if (mode === 0o600) checks.push(check('token-perm', 'ok', '0600（仅属主可读写）'))
      else checks.push(check('token-perm', 'fail', `权限 ${mode.toString(8).padStart(4, '0')}（应为 0600）`,
        `chmod 600 "${tokenPath.path}"`))
    } catch (e) {
      checks.push(check('token-perm', 'unknown', `无法读取权限位（${e?.code || e?.message || e}）`, '确认文件存在且可 stat 后重跑'))
    }
  }

  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0 }
  for (const c of checks) summary[c.status] += 1
  const verdict = summary.fail ? 'fail' : summary.warn ? 'warn' : 'ok'
  return { checks, summary, verdict, workspace: cwd }
}