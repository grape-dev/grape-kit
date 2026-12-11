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
 */

const SECTION_RE = /^##\s+(?:v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\s*(?:\([^)]*\))?\s*$/

/** 取 CHANGELOG 中第一个版本节头（跳过围栏代码块），无命中返回 null */
export function parseLatestVersionSection(md) {
  if (typeof md !== 'string' || !md) return null
  let fence = null
  for (const raw of md.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      if (!fence) fence = open[1][0]
      else if (open[1][0] === fence) fence = null
      continue
    }
    if (fence) continue
    const hit = SECTION_RE.exec(line)
    if (hit) return hit[1]
  }
  return null
}

/** semver 比较：先按数值比 major.minor.patch，再按 prerelease 规则（纯数字按数值、否则 ASCII） */
export function compareVersions(a, b) {
  const [coreA, preA = ''] = String(a).replace(/^v/, '').split('-', 2)
  const [coreB, preB = ''] = String(b).replace(/^v/, '').split('-', 2)
  const pa = coreA.split('.').map((n) => Number(n))
  const pb = coreB.split('.').map((n) => Number(n))
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  // 有 prerelease < 无 prerelease（1.0.0-rc.1 < 1.0.0）
  if (!preA && !preB) return 0
  if (!preA) return 1
  if (!preB) return -1
  const sa = preA.split('.')
  const sb = preB.split('.')
  for (let i = 0; i < Math.max(sa.length, sb.length); i += 1) {
    if (sa[i] === undefined) return -1
    if (sb[i] === undefined) return 1
    const na = /^\d+$/.test(sa[i])
    const nb = /^\d+$/.test(sb[i])
    if (na && nb) {
      const d = Number(sa[i]) - Number(sb[i])
      if (d !== 0) return d > 0 ? 1 : -1
    } else if (na !== nb) {
      return na ? -1 : 1 // 数字标识符优先级低于字母（semver 11.4.3）
    } else if (sa[i] !== sb[i]) {
      return sa[i] > sb[i] ? 1 : -1
    }
  }
  return 0
}

/**
 * 三态判定：返回 `{ state: 'ok' | 'warn' | 'fail', line }`。
 * `line` 自带 printChecks 可识别的三态前缀（ok / warn / fail），warn 渲染为 [--]（信息行，不算未就绪）。
 * `changelogText` 为 null / 空串按「无版本节」处理——旧安装包没有 CHANGELOG.md 时 doctor 不得崩溃。
 */
export function changelogVersionCheck({ pkgVersion, changelogText }) {
  const pkg = String(pkgVersion || '').trim()
  const latest = parseLatestVersionSection(changelogText)
  if (latest && compareVersions(latest, pkg) === 0) {
    return { state: 'ok', line: `ok（CHANGELOG 与 package.json 均为 ${pkg}）` }
  }
  if (latest && compareVersions(pkg, latest) < 0) {
    return { state: 'fail', line: `fail（package.json ${pkg} 落后于 CHANGELOG ${latest}；账先于包纪律被破坏，请先补 package.json version）` }
  }
  return {
    state: 'warn',
    line: `warn（CHANGELOG 最新版本节 ${latest || '缺失'}，package.json ${pkg}；发版前需补账）`,
  }
}