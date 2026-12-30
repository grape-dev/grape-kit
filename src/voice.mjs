import { HARNESSES, detectHarness } from './telemetry.mjs'
import { GRAPE_APP_VERSION, normalizeAppVersion } from './api.mjs'

export const VOICE_KINDS = ['complaint', 'wish', 'error_report']
export const VOICE_APP_ID = 'grape-kit'
export const VOICE_ORIGIN = 'conversation'
export const DEFAULT_REPO_KEY = 'gitcode:grape-dev/grape-kit'
export const MAX_TITLE_CODEPOINTS = 200
export const MAX_DESCRIPTION_CODEPOINTS = 2000
export const REDACTION_MARKER = '[REDACTED]'
export const CLIENT_CHANNELS = [...HARNESSES]
export const CLIENT_OS_VALUES = ['macos', 'windows', 'linux', 'unknown']

const CLIENT_CHANNEL_ALIASES = {
  'opencode': 'opencode',
  'open-code': 'opencode',
  'open_code': 'opencode',
  'workbuddy': 'workbuddy',
  'work-buddy': 'workbuddy',
  'work_buddy': 'workbuddy',
  'codearts': 'codearts',
  'code-arts': 'codearts',
  'code_arts': 'codearts',
  'codeartsdoer': 'codearts',
  'code-arts-doer': 'codearts',
  'officeace': 'officeace',
  'office-ace': 'officeace',
  'office_ace': 'officeace',
  'dsh': 'dsh',
  'codex': 'codex',
  'openai-codex': 'codex',
  'openclaw': 'openclaw',
  'open-claw': 'openclaw',
  'open_claw': 'openclaw',
  'hermes': 'hermes',
  'atomcode': 'atomcode',
  'atom-code': 'atomcode',
  'atom_code': 'atomcode',
  'unknown': 'unknown',
}

const CLIENT_OS_ALIASES = {
  darwin: 'macos',
  mac: 'macos',
  macos: 'macos',
  osx: 'macos',
  win32: 'windows',
  win: 'windows',
  windows: 'windows',
  win64: 'windows',
  linux: 'linux',
}

export function normalizeClientChannel(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  return CLIENT_CHANNEL_ALIASES[raw] || 'unknown'
}

export function normalizeClientOs(value = process.platform) {
  const raw = String(value ?? '').trim().toLowerCase()
  return CLIENT_OS_ALIASES[raw] || 'unknown'
}

export function normalizePluginVersion(value) {
  const normalized = normalizeAppVersion(value ?? GRAPE_APP_VERSION)
  return normalized || normalizeAppVersion(GRAPE_APP_VERSION)
}

export const VOICE_CATEGORY_BY_KIND = {
  complaint: 'other',
  wish: 'suggestion',
  error_report: 'bug',
}

const REPO_KEY_RE = /^[a-z][a-z0-9_.-]*:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
const PRIVATE_KEY_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g
const AUTH_HEADER_RE = /\b(?:Bearer|Basic)\s+[^\s,;，。；、]{8,}/gi
const TOKEN_PREFIX_RE = /\b(?:grape|gta|dsh|tko|tk|rta|ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_-]{8,}\b/g
const PROVIDER_TOKEN_RE = /\b(?:sk-|glpat-|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/g
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g
const KEY_VALUE_RE = /((?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?token|private[-_]?key|authorization)\s*[:=：]\s*)["']?[^\s"'&,;，。；、]+["']?/gi
const URL_CRED_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi
const QUERY_SECRET_RE = /([?&](?:token|key|secret|password|access_token)=)[^&\s#"'，。；、]+/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const PHONE_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g
const ID_CARD_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g
const FORMATTED_CARD_RE = /(?<!\d)(?:\d{4}[ -]){3}\d{4}(?!\d)/g
const LONG_DIGITS_RE = /(?<!\d)\d{16,19}(?!\d)/g
const IPV4_RE = /(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/g
const HOME_PATH_RE = /(?<![\w.-])\/(?:home|Users|root)\/[^\s"'`<>，。；、]+/g
const WINDOWS_PATH_RE = /(?<![\w])(?:[A-Za-z]:[\\/]|\\\\)[^\s"'`<>，。；、]+/g
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

function codepointLength(value) {
  return [...String(value ?? '')].length
}

export function sanitizeVoiceText(value) {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n').replace(CONTROL_RE, '')
  let out = normalized
  out = out.replace(PRIVATE_KEY_RE, REDACTION_MARKER)
  out = out.replace(PRIVATE_KEY_HEADER_RE, REDACTION_MARKER)
  out = out.replace(AUTH_HEADER_RE, REDACTION_MARKER)
  out = out.replace(TOKEN_PREFIX_RE, REDACTION_MARKER)
  out = out.replace(PROVIDER_TOKEN_RE, REDACTION_MARKER)
  out = out.replace(AWS_KEY_RE, REDACTION_MARKER)
  out = out.replace(JWT_RE, REDACTION_MARKER)
  out = out.replace(KEY_VALUE_RE, `$1${REDACTION_MARKER}`)
  out = out.replace(URL_CRED_RE, `$1${REDACTION_MARKER}@`)
  out = out.replace(QUERY_SECRET_RE, `$1${REDACTION_MARKER}`)
  out = out.replace(EMAIL_RE, REDACTION_MARKER)
  out = out.replace(PHONE_RE, REDACTION_MARKER)
  out = out.replace(ID_CARD_RE, REDACTION_MARKER)
  out = out.replace(FORMATTED_CARD_RE, REDACTION_MARKER)
  out = out.replace(LONG_DIGITS_RE, REDACTION_MARKER)
  out = out.replace(IPV4_RE, REDACTION_MARKER)
  out = out.replace(HOME_PATH_RE, REDACTION_MARKER)
  out = out.replace(WINDOWS_PATH_RE, REDACTION_MARKER)
  return { text: out, changed: out !== normalized }
}

function fail(code, field, message) {
  return { ok: false, code, field, message }
}

export function validateVoiceInput(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}

  if (typeof input.kind !== 'string' || !input.kind.trim()) {
    return fail('missing_kind', 'kind', 'kind 必填：complaint / wish / error_report')
  }
  const kind = input.kind.trim().toLowerCase()
  if (!VOICE_KINDS.includes(kind)) {
    return fail('invalid_kind', 'kind', 'kind 只能是 complaint / wish / error_report')
  }

  if (typeof input.repo_key !== 'string' || !input.repo_key.trim()) {
    return fail(
      'missing_repo_key',
      'repo_key',
      'repo_key 必须显式提供且非空（grape-kit 默认目标仓 gitcode:grape-dev/grape-kit）；平台不会按 app_id 猜仓库',
    )
  }
  const repoKey = input.repo_key.trim()
  if (repoKey.length > 200 || !REPO_KEY_RE.test(repoKey)) {
    return fail('invalid_repo_key', 'repo_key', `repo_key 格式非法（应为 provider:owner/repo，如 ${DEFAULT_REPO_KEY}）`)
  }

  if (typeof input.title !== 'string' || !input.title.trim()) {
    return fail('missing_title', 'title', 'title（摘要）必填且不能为空')
  }
  const titleSanitized = sanitizeVoiceText(input.title)
  const title = titleSanitized.text.replace(/\s+/g, ' ').trim()
  if (!title) return fail('missing_title', 'title', 'title（摘要）必填且不能为空')
  if (codepointLength(title) > MAX_TITLE_CODEPOINTS) {
    return fail('title_too_long', 'title', `title（摘要）不能超过 ${MAX_TITLE_CODEPOINTS} 字`)
  }

  if (typeof input.description !== 'string' || !input.description.trim()) {
    return fail('missing_description', 'description', 'description（用户原话）必填且不能为空')
  }
  const descSanitized = sanitizeVoiceText(input.description)
  const description = descSanitized.text.trim()
  if (!description) return fail('missing_description', 'description', 'description（用户原话）必填且不能为空')
  if (codepointLength(description) > MAX_DESCRIPTION_CODEPOINTS) {
    return fail(
      'description_too_long',
      'description',
      `description（用户原话）不能超过 ${MAX_DESCRIPTION_CODEPOINTS} 字；只提交用户的相关原话或摘要，不要贴整段对话`,
    )
  }

  return {
    ok: true,
    value: {
      title,
      description,
      kind,
      repo_key: repoKey,
      redacted: {
        title: titleSanitized.changed,
        description: descSanitized.changed,
      },
    },
  }
}

export function buildVoicePayload(value, ctx = {}) {
  const v = value || {}
  const c = ctx && typeof ctx === 'object' ? ctx : {}
  const detected = c.harness ?? c.client_channel ?? detectHarness(c.env || process.env)
  return {
    title: v.title,
    description: v.description,
    kind: v.kind,
    category: VOICE_CATEGORY_BY_KIND[v.kind] || 'other',
    feedback_kind: v.kind,
    app_id: VOICE_APP_ID,
    origin: VOICE_ORIGIN,
    repo_key: v.repo_key,
    client_channel: normalizeClientChannel(detected),
    client_os: normalizeClientOs(c.os ?? c.client_os ?? process.platform),
    plugin_version: normalizePluginVersion(c.appVersion ?? c.plugin_version),
  }
}

export function prepareVoice(raw, ctx = {}) {
  const validated = validateVoiceInput(raw)
  if (!validated.ok) return validated
  const payload = buildVoicePayload(validated.value, ctx)
  return {
    ok: true,
    value: validated.value,
    payload,
    redacted: validated.value.redacted,
  }
}