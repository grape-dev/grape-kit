/**
 * Issue #66 · git 工作树探测 + 工作区本地产物排除（单一实现）。
 * Issue #67 · 已跟踪路径不得被 ignore 规则「假阳性」放行（`ls-files` 跟踪检测 + 真实语义复核）。
 *
 * 目标：确保待落盘路径不会被 `git add -A` 带入提交。判据按真实 git 语义执行，
 * 任一环节无法确认即 **fail-closed**（`strict` 抛错拒写，非 strict 返回 `excluded:false` 告警）：
 *   1. `git rev-parse --show-toplevel` 判定工作树根（子目录工作区返回父仓根）；
 *   2. `git ls-files --error-unmatch -- <rel>` 显式检测跟踪态：**ignore 规则不保护已跟踪文件**，
 *      已跟踪即拒绝并给出 `git rm --cached` 迁移指引；
 *   3. 写入 `.git/info/exclude`，再用真实 git 语义 `git check-ignore -q <rel>` 复核（已跟踪文件不受 ignore 保护）。
 *
 * `src/tools.mjs` 的 `ensureGrapeIgnored` 与 `src/skill-materialize.mjs` 的
 * `ensureLocalOnlyIgnored` 只保留错误类型 / `strict` 语义适配，判据、规则锚定、
 * exclude 定位与复核实现在这里收敛，避免两处判据漂移。
 *
 * 关键约束（易踩坑）：
 * - 判据是 `git rev-parse --show-toplevel`：子目录返回父仓根；worktree 的 `.git` 是文件，
 *   `existsSync(join(ws, '.git'))` 不可靠。
 * - exclude 路径由 `git rev-parse --git-path info/exclude` 求得，**cwd=toplevel 且以 toplevel
 *   为解析基准**：在子目录直接求值会得到 `../.git/info/exclude`，换基准即写错文件。
 * - 规则必须按仓根锚定：`'/' + posix.relative(toplevel, join(baseDir, rel))`。仅换判据而沿用
 *   相对 baseDir 的 `/.grape/` 会匹配不到 `<父仓>/<子目录>/.grape/`，仍是零排除（假修复）。
 * - **ignore 规则不保护已跟踪文件**：只看规则匹配、不看 index 的复核会把已跟踪凭据路径
 *   判成「已排除」（假阳性）。先用 `git ls-files --error-unmatch` 检测跟踪态，已跟踪即 fail-closed
 *   并给出 `git rm --cached` 指引；复核一律走真实 git 语义（看 index），退出 0 才置 `excluded:true`。
 * - 符号链接工作区：base 是逻辑链接路径、toplevel 是物理路径，两侧 realpath 后再求相对路径，
 *   否则会算出 `../../link/...` 而误判越界。
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

/** 共享排除模块的稳定错误：调用方负责包成自身错误类型（GrapeApiError / MaterializeError）。 */
export class GitIgnoreError extends Error {
  constructor(message, { rule = '', excludePath = '', target = '', toplevel = '', tracked = false } = {}) {
    super(message)
    this.name = 'GitIgnoreError'
    this.rule = rule
    this.exclude_path = excludePath
    this.target = target
    this.toplevel = toplevel
    this.tracked = tracked
  }
}

const reasonOf = (e) => {
  const raw = String(e?.stderr || e?.message || e || '').trim()
  const line = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || ''
  return line
}

const git = (cwd, args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
})

/** 静默探测调用：只看退出码（跟踪态检测 / check-ignore 复核），stderr 留给调用方诊断 */
const gitQuiet = (cwd, args) => execFileSync('git', args, {
  cwd, encoding: null, stdio: ['ignore', 'ignore', 'pipe'],
})

/** 相对路径统一成正斜杠，去掉首尾斜杠（保留目录/文件语义由调用方另行判断） */
const toPosix = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')

/** baseDir 可能尚未创建：向上找到最近的存在目录再探测，避免「未来目录」被误判非 git。 */
function nearestExistingDir(start) {
  let cur = resolve(start)
  for (;;) {
    if (existsSync(cur)) return cur
    const parent = dirname(cur)
    if (parent === cur) return cur
    cur = parent
  }
}

/**
 * 探测 `cwd` 是否位于 git 工作树内。
 * @returns {{is_git:true,toplevel:string,probe_dir:string}|{is_git:false,reason:string,dot_git?:string,unresolved?:boolean}}
 */
export function resolveWorkTree(cwd) {
  const requested = resolve(String(cwd || process.cwd()))
  const probeDir = nearestExistingDir(requested)
  let reason = ''
  try {
    const top = git(probeDir, ['rev-parse', '--show-toplevel']).trim()
    if (top) return { is_git: true, toplevel: resolve(top), probe_dir: probeDir }
    reason = 'git rev-parse --show-toplevel 输出为空'
  } catch (e) {
    reason = reasonOf(e) || 'git 不可用或不在工作树内'
  }
  // `.git` 存在但 rev-parse 失败（伪 .git / 损坏 worktree / 越权）：保守视为「无法确认」，
  // strict 调用方据此拒绝写盘，不能静默降级成非 git。
  const dotGit = join(requested, '.git')
  if (existsSync(dotGit)) {
    return { is_git: false, unresolved: true, dot_git: dotGit, reason }
  }
  return { is_git: false, reason }
}

/** 归一化 exclude 行：忽略注释/空行，去掉首尾斜杠后比较 */
const normalizeRule = (line) => {
  const t = String(line ?? '').trim()
  if (!t || t.startsWith('#')) return ''
  return t.replace(/^\/+/, '').replace(/\/+$/, '')
}

/**
 * 是否已有等价规则。
 * 关键：带 `/`（含前导 `/`）的规则在 gitignore 中相对仓根锚定，不能把 `/.grape` 当成
 * 「任意层级 .grape」；只有无斜杠裸名才匹配任意层级。
 */
function hasEquivalentRule(excludeText, targetRel) {
  const target = normalizeRule(targetRel)
  const base = target.split('/').pop()
  for (const line of String(excludeText || '').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw || raw.startsWith('#')) continue
    const body = raw.replace(/\/+$/, '')
    const anchored = raw.startsWith('/') || body.includes('/')
    const got = normalizeRule(raw)
    if (anchored) {
      if (got === target) return true
    } else if (got === base) {
      return true
    }
  }
  return false
}

/** realpath（符号链接工作区；不可解析时退回原路径） */
const realpathOr = (p) => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/**
 * 跟踪态检测：`git ls-files --error-unmatch -- <rel>`（cwd=toplevel）。
 * exit 0 → 已跟踪；exit 1 → 未跟踪；其它（git 不可用 / 仓库异常）→ 无法确认，调用方 fail-closed。
 * @returns {{tracked:true}|{tracked:false}|{unknown:string}}
 */
function probeTracked(top, relPath) {
  try {
    gitQuiet(top, ['ls-files', '--error-unmatch', '--', relPath])
    return { tracked: true }
  } catch (e) {
    if (e?.status === 1) return { tracked: false }
    const detail = reasonOf(e)
    return { unknown: `git ls-files exit ${e?.status ?? 'unknown'}${detail ? `: ${detail}` : ''}` }
  }
}

/**
 * 把工作区本地产物按仓根锚定写入 git exclude，并用真实语义 `check-ignore` 复核。
 *
 * @param {string} baseDir 工作区目录（可为仓根，也可为父仓内子目录）
 * @param {string} rel     相对 baseDir 的排除目标（文件或目录；目录以 `/` 结尾）
 * @param {{strict?:boolean, probe?:string}} [opts]
 *   strict=true 复核失败抛 GitIgnoreError；false 返回 `{excluded:false, warning}` 降级。
 *   probe 为可选的相对 baseDir 复核路径（如目录规则下再精确到具体凭据文件）。
 * @returns {{is_git:boolean,excluded:boolean,exclude_path?:string,rule?:string,warning?:string,reason?:string}}
 */
export function ensureIgnored(baseDir, rel, { strict = true, probe = '' } = {}) {
  const base = resolve(String(baseDir || process.cwd()))
  const relRaw = String(rel ?? '')
  const relSpec = toPosix(relRaw)
  if (!relSpec) throw new GitIgnoreError('排除目标不能为空')
  if (isAbsolute(relRaw) || /^[A-Za-z]:[\\/]/.test(relRaw) || relSpec.split('/').includes('..')) {
    throw new GitIgnoreError(`排除目标必须是工作区内相对路径（收到 ${relRaw}）`)
  }
  const dirRule = /\/\s*$/.test(relRaw)
  const fail = (message, detail = {}, isGit = false) => {
    if (strict) {
      const err = new GitIgnoreError(message, detail)
      // 失败也要带元数据：调用方（materialize / 换券）据此披露 is_git / rule / exclude_path，
      // 不得把「位于 git 工作树内但无法确认排除」误报成非 git 工作区。
      err.gitIgnore = {
        is_git: isGit,
        excluded: false,
        ...(detail.rule ? { rule: detail.rule } : {}),
        ...(detail.excludePath ? { exclude_path: detail.excludePath } : {}),
      }
      throw err
    }
    return { is_git: isGit, excluded: false, warning: message, reason: message, ...detail }
  }

  const wt = resolveWorkTree(base)
  if (!wt.is_git) {
    if (wt.unresolved) {
      return fail(`检测到 ${wt.dot_git} 但无法解析 git 工作树（${wt.reason}）`, { target: relSpec })
    }
    // 非 git 独立目录：调用方维持跳过语义；不得据此输出任何「无提交风险」安全结论。
    return { is_git: false, excluded: false, reason: wt.reason || '非 git 工作树' }
  }

  const top = wt.toplevel
  let excludeRel = ''
  try {
    excludeRel = git(top, ['rev-parse', '--git-path', 'info/exclude']).trim()
  } catch (e) {
    return fail(`无法解析 git exclude 路径（${reasonOf(e) || 'git rev-parse --git-path info/exclude 失败'}）`, { toplevel: top }, true)
  }
  if (!excludeRel) return fail('无法解析 git exclude 路径（git rev-parse --git-path 输出为空）', { toplevel: top }, true)
  const excludePath = resolve(top, excludeRel)

  // 符号链接工作区：base 是逻辑链接路径、top 是 git 解析出的物理路径，两侧 realpath 后再求相对路径。
  const realBase = realpathOr(base)
  const realTop = realpathOr(top)
  const targetAbs = join(realBase, relSpec)
  const targetRel = toPosix(relative(realTop, targetAbs))
  if (!targetRel || isAbsolute(targetRel) || targetRel === '..' || targetRel.startsWith('../')) {
    return fail(`排除目标 ${targetAbs} 不在仓库 ${top} 内`, { excludePath, toplevel: top }, true)
  }
  const rule = `/${targetRel}${dirRule ? '/' : ''}`

  // 复核路径必须相对 toplevel 且 cwd=toplevel；直接拿 baseDir 相对路径会在子目录工作区错位。
  let probeRel = targetRel
  if (probe) {
    probeRel = isAbsolute(probe)
      ? toPosix(relative(realTop, realpathOr(probe)))
      : toPosix(relative(realTop, join(realBase, toPosix(probe))))
  }
  if (!probeRel || isAbsolute(probeRel) || probeRel.startsWith('../') || probeRel === '..') {
    return fail(`复核目标 ${probeRel || probe} 不在仓库 ${top} 内`, { rule, excludePath, toplevel: top }, true)
  }

  // ① 跟踪态前置检测：ignore 规则不保护已跟踪文件（只看规则匹配的复核会给出假阳性）
  const trackedTargets = probeRel === targetRel ? [targetRel] : [targetRel, probeRel]
  for (const p of trackedTargets) {
    const st = probeTracked(top, p)
    if (st.unknown) {
      return fail(`无法确认 ${p} 的 git 跟踪状态（${st.unknown}）`, { rule, excludePath, target: p, toplevel: top }, true)
    }
    if (st.tracked) {
      return fail(
        `该路径 "${p}" 已被跟踪，ignore 规则不保护已跟踪文件；请先 \`git rm --cached ${p}\` 并提交移除跟踪后再重试`,
        { rule, excludePath, target: p, tracked: true, toplevel: top },
        true,
      )
    }
  }

  // ② 写入 exclude（幂等：已有等价规则不重复追加）
  const cur = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
  if (!hasEquivalentRule(cur, targetRel)) {
    try {
      mkdirSync(dirname(excludePath), { recursive: true })
      const sep0 = cur && !cur.endsWith('\n') ? '\n' : ''
      writeFileSync(excludePath, `${cur}${sep0}${rule}\n`)
    } catch (e) {
      return fail(`无法写入 git exclude（${reasonOf(e)}）`, { rule, excludePath, toplevel: top }, true)
    }
  }

  // ③ 真实 git 语义复核；目录 pathspec 补尾斜杠，不存在的目录不带斜杠会漏判
  const checkPath = dirRule && probeRel === targetRel ? `${probeRel}/` : probeRel
  try {
    gitQuiet(top, ['check-ignore', '-q', '--', checkPath])
  } catch (e) {
    const detail = reasonOf(e)
    const message = `check-ignore 复核未通过（目标 ${checkPath}${detail ? `；${detail}` : ''}）`
    if (strict) {
      const err = new GitIgnoreError(message, { rule, excludePath, target: checkPath, toplevel: top })
      // 失败分支与上方 fail() 同形挂元数据：调用方（materialize / 换券）据此披露 is_git / rule /
      // exclude_path，不得把「位于 git 工作树内但无法确认排除」误报成非 git 工作区。
      err.gitIgnore = { is_git: true, excluded: false, rule, exclude_path: excludePath }
      throw err
    }
    return { is_git: true, excluded: false, exclude_path: excludePath, rule, warning: message }
  }
  return { is_git: true, excluded: true, exclude_path: excludePath, rule }
}