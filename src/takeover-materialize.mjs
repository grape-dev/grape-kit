import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'

function safePath(root, rel) {
  const clean = String(rel || '').replaceAll('\\', '/').replace(/^\.?\//, '')
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('../') || clean.includes('/../') || isAbsolute(clean)) {
    return ''
  }
  const p = resolve(root, normalize(clean))
  return p.startsWith(resolve(root) + sep) || p === resolve(root) ? p : ''
}

function writeText(root, rel, content, mode = 0o644) {
  const p = safePath(root, rel)
  if (!p) return ''
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, String(content ?? ''), 'utf8')
  try { chmodSync(p, mode) } catch {}
  return p
}

/**
 * Materialize takeover bundle assets into the local workspace.
 *
 * The platform sends skill files (inline or zip_url), shell scripts and the
 * tko_ token only in the tool result. WorkBuddy previously rendered them but
 * never wrote them, so agents could not read references or authenticate.
 *
 * @returns {{root:string, skill_files:string[], script_files:string[], token_file:string, warnings:string[]}}
 */
export function materializeTakeoverBundle(json, opts = {}) {
  const bundle = json?.bundle || {}
  const ws = bundle.workspace || {}
  const root = resolve(opts.cwd || ws.cwd_hint || process.cwd())
  const out = { root, skill_files: [], script_files: [], token_file: '', warnings: [] }
  try { mkdirSync(root, { recursive: true }) } catch {}

  const skill = bundle.assets?.skill || bundle.assets?.skills || null
  const skills = Array.isArray(skill) ? skill : (skill ? [skill] : [])
  for (const s of skills) {
    const name = String(s?.name || s?.skill || 'skill').replaceAll('\\', '/').split('/').pop() || 'skill'
    const base = `.grape-takeover-skills/${name}`
    const files = s?.files && typeof s.files === 'object' ? s.files : {}
    for (const [rel, content] of Object.entries(files)) {
      const p = writeText(root, `${base}/${rel}`, content, 0o644)
      if (p) out.skill_files.push(p)
    }
    if (!Object.keys(files).length && s?.zip_url) {
      out.warnings.push(`skill_zip_pending:${name}:${s.zip_url}`)
    }
    if (Object.keys(files).length && !out.skill_files.some((p) => p.includes(`${base}/references/`) || p.includes(`${base}/reference/`))) {
      out.warnings.push(`skill_no_references:${name}`)
    }
  }

  const scripts = bundle.assets?.scripts ?? bundle.scripts
  const list = Array.isArray(scripts) ? scripts : (scripts && typeof scripts === 'object' ? Object.entries(scripts).map(([k, v]) => ({ filename: k, content: v })) : [])
  for (const s of list) {
    const filename = String(s?.filename || s?.name || s?.os || s?.platform || 'takeover-script.sh').replaceAll('\\', '/').split('/').pop()
    const content = s?.content ?? s?.script ?? s?.text ?? (typeof s === 'string' ? s : '')
    const p = writeText(root, `.grape-takeover/${filename}`, content, 0o700)
    if (p) out.script_files.push(p)
  }

  const token = bundle.env?.GRAPE_SESSION_TOKEN || bundle.env?.GRAPE_API_TOKEN || ''
  if (token) {
    const p = writeText(root, '.grape-takeover-token', `${token}\n`, 0o600)
    if (p) out.token_file = p
  } else {
    out.warnings.push('takeover_token_missing')
  }
  return out
}

export function takeoverMaterializationNote(result) {
  if (!result) return ''
  const lines = []
  if (result.skill_files.length) {
    lines.push(`- 技能已物化: ${result.skill_files.length} 个文件`)
  }
  if (result.script_files.length) lines.push(`- 接管脚本已写入: ${result.script_files.length} 个`)
  if (result.token_file) lines.push(`- tko_ 已写入: ${result.token_file} (0600)`)
  if (result.warnings.length) lines.push(`- 落盘警告: ${result.warnings.join('; ')}`)
  return lines.join('\n')
}