/**
 * doctor「CHANGELOG 版本节」一致性检查（Issue #61）——解析 / 比较 / 三态文案，无 I/O、无依赖。
 *
 * 判定口径（发版簿记纪律「账先于包」）：
 * - CHANGELOG 最新版本节 == package.json version → ok；
 * - CHANGELOG 无版本节（文件缺失 / 只有 Unreleased）或落后于 package.json → warn（发版前需补账，不是故障）；
 * - package.json 落后于 CHANGELOG（账已记、包没更）→ fail（纪律被破坏，必须修）。
 *
 * 「最新版本节」取文件中**第一个** `## <semver> [(日期)]` 头（CHANGELOG 已按发布倒序），
 * 而不是日期最大者：未发布节的日期口径不可靠。围栏代码块内的示例标题与其它二级标题不计。
 *
 * semver 比较复用 src/update-check.mjs 的 compareVersions（单源，避免两份实现分叉）；
 * 不可解析（返回 null）按「未知态」warn 处理。
 */
import { compareVersions } from './update-check.mjs'

const SECTION_RE = /^##\s+(?:v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\s*(?:\([^)]*\))?\s*$/

/** 取 CHANGELOG 中第一个版本节头（跳过围栏代码块），无命中返回 null。
 *  围栏按「开围栏字符 + 长度」闭合：只有同类字符且长度 >= 开围栏才闭合，
 *  故四重反引号围栏内的三重反引号不误当闭合（其中标题不计）。 */
export function parseLatestVersionSection(md) {
  if (typeof md !== 'string' || !md) return null
  let fence = null // { ch, len }
  for (const raw of md.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      const ch = open[1][0]
      const len = open[1].length
      if (!fence) fence = { ch, len }
      else if (ch === fence.ch && len >= fence.len) fence = null
      continue
    }
    if (fence) continue
    const hit = SECTION_RE.exec(line)
    if (hit) return hit[1]
  }
  return null
}

/**
 * 三态判定：返回 `{ state: 'ok' | 'warn' | 'fail', line }`。
 * `line` 自带 printChecks 可识别的三态前缀（ok / warn / fail），warn 渲染为 [--]（信息行，不算未就绪）。
 * `changelogText` 为 null / 空串按「无版本节」处理——旧安装包没有 CHANGELOG.md 时 doctor 不得崩溃。
 * 版本不可解析时 compareVersions 返回 null，走「未知态」warn（不误判 ok / fail）。
 */
export function changelogVersionCheck({ pkgVersion, changelogText }) {
  const pkg = String(pkgVersion || '').trim()
  const latest = parseLatestVersionSection(changelogText)
  const cmp = latest ? compareVersions(latest, pkg) : null
  if (cmp === 0) {
    return { state: 'ok', line: `ok（CHANGELOG 与 package.json 均为 ${pkg}）` }
  }
  if (cmp === 1) {
    return { state: 'fail', line: `fail（package.json ${pkg} 落后于 CHANGELOG ${latest}；账先于包纪律被破坏，请先补 package.json version）` }
  }
  return {
    state: 'warn',
    line: `warn（CHANGELOG 最新版本节 ${latest || '缺失'}，package.json ${pkg}；发版前需补账）`,
  }
}