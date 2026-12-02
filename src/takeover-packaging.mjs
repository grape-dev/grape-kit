import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

function safeTarget(root, rel) {
  const clean = String(rel || '').replaceAll('\\', '/').replace(/^\.?\//, '')
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('../') || clean.includes('/../') || isAbsolute(clean)) return ''
  const p = resolve(root, clean)
  return p === resolve(root) || p.startsWith(resolve(root) + sep) ? p : ''
}

function writeFile(root, rel, content, mode) {
  const target = safeTarget(root, rel)
  if (!target) return ''
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, String(content ?? ''), 'utf8')
  try { chmodSync(target, mode) } catch {}
  return target
}

/**
 * 写平台下发的接管脚本与 tko_ 凭据文件。
 *
 * 服务端把脚本放在 bundle.assets.scripts、token 放在 bundle.env.GRAPE_SESSION_TOKEN；
 * kit 之前只在 render 里展示，没有落盘，导致后续 shell / 内置脚本找不到 token。
 * 路径与技能物化同源（workspace 优先），token 恒 0600。
 */
export function materializeTakeoverPackaging(bundle, workspace) {
  const root = resolve(String(workspace || bundle?.workspace?.cwd_hint || process.cwd()))
  const out = { root, script_files: [], token_file: '', warnings: [] }
  const scripts = bundle?.assets?.scripts ?? bundle?.scripts
  const list = Array.isArray(scripts)
    ? scripts
    : (scripts && typeof scripts === 'object'
      ? Object.entries(scripts).map(([k, v]) => ({ filename: k, content: v }))
      : [])
  for (const s of list) {
    const rawName = String(s?.filename || s?.name || s?.os || s?.platform || 'takeover-script.sh')
    if (rawName.includes('/') || rawName.includes('\\') || rawName.includes('..') || isAbsolute(rawName)) {
      out.warnings.push(`script_path_rejected:${rawName}`)
      continue
    }
    const content = s?.content ?? s?.script ?? s?.text ?? (typeof s === 'string' ? s : '')
    const p = writeFile(root, `.grape-takeover/${rawName}`, content, 0o700)
    if (p) out.script_files.push(p)
  }
  const token = bundle?.env?.GRAPE_SESSION_TOKEN || ''
  if (!token) {
    out.warnings.push('takeover_token_missing')
    return out
  }
  const rawAuth = String(bundle?.env?.GRAPE_AUTH_FILE || '').trim()
  let rel = '.grape-takeover-token'
  if (rawAuth) {
    const replaced = rawAuth.replaceAll('{{CWD}}', root)
    if (safeTarget(root, replaced)) rel = replaced
    else if (safeTarget(root, rawAuth)) rel = rawAuth
  }
  const tokenPath = writeFile(root, rel, `${token}\n`, 0o600)
  if (tokenPath) out.token_file = tokenPath
  else out.warnings.push('takeover_token_path_rejected')
  return out
}