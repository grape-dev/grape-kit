/**
 * Issue #28 · 技能物化：把平台下发的 `bundle.assets.skill` 落成本次运行工作区里的真实文件。
 *
 * 设计约束（docs/issue-28/plan.md）：
 * - 副作用（网络 / 解压 / 写盘）集中在本模块，`grape_takeover_start` 的 render 保持同步纯函数；
 * - 零新增依赖：zip 走 Node 原生 `zlib.inflateRawSync` + 最小 ZIP 解析（仅 store / deflate）；
 * - **不抛错**：物化失败不应让已建立的接管会话失效——返回 `status:'failed'` + `reason`，由渲染显式告警；
 * - 安全：技能名白名单 + 条目路径逐段校验 + 落盘前缀校验 + 逐级 lstat 拒符号链接；恒不写 `.skills/`
 *   （worker 会 rmtree 该目录）。
 *
 * 三态：
 *   inline     `assets.skill.files`（数组或「路径→内容」映射）
 *   zip        `assets.skill.zip_url`（下载后解压，可带 `<skill>/` 顶层前缀）
 *   legacy     无 `assets.skill`（旧版平台）→ 显式提示本次未物化
 *
 * Issue #39 · 引用形态（`files` 条目只持 `__obs_key__` 等引用键，无 content/text/data/body）：
 * 平台可能把技能包下发成 OBS 引用而非正文。客户端不解析 OBS（无凭据、不耦合桶策略）——能解析就拉 zip 物化
 * （资产内短签 URL，或契约端点 `GET /api/skills/by-id/{id}/download`：OBS 形态回 `{url, expires_in}`、
 * 其余形态直出 zip 二进制），解析不出就 `failed()` 明示「需服务端转 inline/zip_url 下发」，
 * 绝不落 0 字节文件（旧实现 `?? ''` 兜底造成的静默误导）。
 */
import { chmodSync, mkdirSync, lstatSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { ensureIgnored, GitIgnoreError } from './git-ignore.mjs'

/** 物化根目录名（工作区相对路径；与 `.skills/` 刻意区分——后者会被 worker 清理） */
export const SKILL_ROOT_DIRNAME = '.grape-takeover-skills'
/** 接管脚本物化目录名（Issue #53：assets.scripts 落到工作区的独立目录，权限 0700） */
export const SCRIPTS_DIRNAME = '.grape-takeover-scripts'
/** 接管凭据文件（Issue #53：env.GRAPE_SESSION_TOKEN 落盘，0600；GRAPE_AUTH_FILE 指向它） */
export const TAKEOVER_TOKEN_FILENAME = '.grape-takeover-token'
/** 技能名白名单：首字符必须字母数字，其余限字母数字与 `._-`，长度 ≤ 64 */
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** 保留名：归一化前的 `.`/`..`、worker 清理用的 `.skills`、物化根本身（大小写不敏感，兼容 Windows/macOS） */
const RESERVED_SKILL_NAMES = new Set(['.', '..', '.skills', SKILL_ROOT_DIRNAME.toLowerCase()])
/** 保留名比较前的规范化：小写 + 去尾部 `.`/空格（Windows 会忽略这两类后缀） */
const normalizeReserved = (value) => {
  const name = String(value ?? '').toLowerCase()
  return name === '.' || name === '..' ? name : name.replace(/[. ]+$/, '')
}
const isReservedName = (value) => RESERVED_SKILL_NAMES.has(normalizeReserved(value))
/** 防护上限（防 zip 炸弹 / 异常大包） */
const MAX_ZIP_BYTES = 32 * 1024 * 1024
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024
const MAX_ASSET_FILES = 512

const ZIP_EOCD_SIG = 0x06054b50
const ZIP_CD_SIG = 0x02014b50
const ZIP_LOCAL_SIG = 0x04034b50

class MaterializeError extends Error {}

/** CRC-32（IEEE 802.3，ZIP 条目校验用）查表实现——零依赖，避免损坏/截断条目被静默落盘 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

const emptyResult = (status, patch = {}) => ({
  status,
  skill: '',
  path: '',
  fileCount: 0,
  hasReferences: false,
  source: '',
  reason: '',
  ...patch,
})

const failed = (reason, skill = '') => emptyResult('failed', { skill, reason: String(reason) })
const toReason = (e) => (e && e.message ? e.message : String(e))

/**
 * 物化失败原因码（Issue #84）：把底层异常归一为稳定码，由 render 映射为用户可执行的修复命令，
 * 不改变 fail-closed 判定本身（拒写条件与文案保持原样）。
 * 码表：git_missing / git_check_ignore_failed / path_not_writable / token_path_symlink /
 *      token_path_is_dir / unclassified。
 */
export function failureReasonCode(e) {
  // R3：GitIgnoreError 常被调用方包成 MaterializeError，instanceof 在包装后失效——
  // 沿 cause 链与本模块显式标记判定，包装不得把 git 排除类失败吞成 unclassified。
  if (e instanceof GitIgnoreError || e?.gitIgnoreError === true || e?.cause instanceof GitIgnoreError) return 'git_check_ignore_failed'
  const code = String(e?.code || '')
  const msg = String(e?.message || e || '')
  if (code === 'ENOENT' && /git/i.test(msg)) return 'git_missing'
  if (/(?:spawnSync|execFileSync)\s+git\s+ENOENT|git[^\n]*ENOENT/i.test(msg)) return 'git_missing'
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(code)) return 'path_not_writable'
  if (/符号链接/.test(msg)) return 'token_path_symlink'
  if (/同名目录|已存在且不是目录/.test(msg)) return 'token_path_is_dir'
  return 'unclassified'
}

/**
 * Issue #39 · 引用形态降级话术（稳定文案，渲染行直接展示给用户）。
 * 语义：不是客户端的兼容 bug，而是下发格式需要服务端转换——用户据此去改平台侧，而不是重试客户端。
 */
export const REFERENCE_FORM_HINT = '引用形态技能需服务端转 inline/zip_url 下发，客户端不解析 OBS 引用'
/** 引用键白名单：只认明确的存储引用字段；没有 inline 内容字段时才认（有正文即正文优先） */
const REFERENCE_KEYS = ['__obs_key__', 'obs_key', 'object_key', 'ref']
/** inline 正文四字段（缺一不可判定为「无正文」） */
const INLINE_CONTENT_KEYS = ['content', 'text', 'data', 'body']
/** 引用拉取超时：接管不能被下载拖死，超时即降级 failed（Spec 风险项） */
const DEFAULT_FETCH_TIMEOUT_MS = 15_000
/** 超时单旋钮（QA 复审）：端点调用与 zip 拉取共用 `opts.fetchTimeoutMs`——
 *  引用解析全程最坏 15s + 15s，不再出现端点吃 apiRequest 30s 默认的半程失控 */
const fetchTimeoutMsOf = (opts) => (Number(opts.fetchTimeoutMs) > 0 ? Number(opts.fetchTimeoutMs) : DEFAULT_FETCH_TIMEOUT_MS)

/**
 * Issue #39 · 判空单一口径（QA 复审）：`null` / `undefined` / 空串一律视为「无正文」。
 * 显式 `content: ''` 与缺正文键同判——不再落 0 字节文件；三处消费方（hasInlineContent /
 * pickContent / 落盘前校验）共用本谓词，口径不再漂移。非字符串真值（0/false/Buffer 等）仍算有正文。
 */
const hasBody = (v) => v !== undefined && v !== null && v !== ''

const hasInlineContent = (holder) => INLINE_CONTENT_KEYS.some((k) => hasBody(holder[k]))
const isHttpUrl = (v) => /^https?:\/\//i.test(String(v ?? '').trim())

/**
 * 引用键取值：条目不得有 inline 正文，且持白名单内的非空引用键。
 * 有正文时一律按 inline 处理（正文优先），避免 `{content:'x', __obs_key__:...}` 被误判成引用。
 */
function refKeyOf(holder) {
  if (!holder || typeof holder !== 'object' || Array.isArray(holder) || Buffer.isBuffer(holder)) return ''
  if (hasInlineContent(holder)) return ''
  for (const k of REFERENCE_KEYS) {
    const v = holder[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

/**
 * 技能名校验：**拒绝而不归一化**——归一化会掩盖攻击面，显式失败可审计（plan.md 决策 4）。
 * @returns {{ok: true, name: string}|{ok: false, reason: string}}
 */
export function validateSkillName(raw) {
  const name = String(raw ?? '').trim()
  if (!name) return { ok: false, reason: '技能名为空（assets.skill.skill / env.GRAPE_BOUND_SKILL 均未给出）' }
  if (isReservedName(name)) return { ok: false, reason: `技能名 "${name}" 属保留目录（大小写/尾点不敏感），拒绝物化` }
  if (/[\\/:]/.test(name) || name.includes('\u0000')) {
    return { ok: false, reason: `技能名 "${name}" 含路径分隔符/盘符/控制字符，拒绝物化` }
  }
  if (!SKILL_NAME_PATTERN.test(name)) {
    return { ok: false, reason: `技能名 "${name}" 不在白名单 ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$，拒绝物化` }
  }
  return { ok: true, name }
}

/**
 * 条目相对路径校验：拒 NUL / 反斜杠 / 绝对路径 / 盘符 / 空段 / `.`·`..` 段 / `.skills` 段。
 * 合法段原样保留（不归一化）；`isDir` 表示以 `/` 结尾的目录条目。
 */
export function checkEntryPath(raw) {
  const text = String(raw ?? '')
  if (!text) return { ok: false, reason: '条目路径为空' }
  if (text.includes('\u0000')) return { ok: false, reason: '条目路径含控制字符（NUL）' }
  if (text.includes('\\')) return { ok: false, reason: `条目路径 "${text}" 含反斜杠（Windows 分隔符 / 盘符不可信）` }
  if (isAbsolute(text) || /^[A-Za-z]:/.test(text)) {
    return { ok: false, reason: `条目路径 "${text}" 为绝对路径或含盘符` }
  }
  const isDir = text.endsWith('/')
  const body = isDir ? text.replace(/\/+$/, '') : text
  if (!body) return { ok: false, reason: `条目路径 "${text}" 无有效段` }
  const segments = body.split('/')
  for (const seg of segments) {
    if (!seg) return { ok: false, reason: `条目路径 "${text}" 含空段` }
    if (seg === '.' || seg === '..') return { ok: false, reason: `条目路径 "${text}" 含上跳/当前目录段` }
    if (normalizeReserved(seg) === '.skills') {
      return { ok: false, reason: `条目路径 "${text}" 落在 .skills/ 内（大小写/尾点不敏感；worker 会清理该目录，禁止写入）` }
    }
    if (seg.includes(':')) return { ok: false, reason: `条目路径 "${text}" 含盘符/备用数据流标记` }
  }
  return { ok: true, rel: segments.join('/'), isDir }
}

const lstatOrNull = (p) => {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

/** 物化根：不存在则建；已存在必须是非符号链接目录（否则可被指向任意位置） */
function prepareRoot(cwd, dirName = SKILL_ROOT_DIRNAME) {
  const root = join(resolve(cwd), dirName)
  const st = lstatOrNull(root)
  if (st) {
    if (st.isSymbolicLink()) throw new MaterializeError(`物化根 "${root}" 是符号链接，拒绝写入`)
    if (!st.isDirectory()) throw new MaterializeError(`物化根 "${root}" 已存在且不是目录，拒绝写入`)
    return { rootReal: realpathSync(root), created: false }
  }
  mkdirSync(root, { recursive: true })
  return { rootReal: realpathSync(root), created: true }
}

/** 从技能目录逐段下钻建子目录：已存在段必须是非符号链接目录 */
function ensureDirPath(baseReal, relDir, mode) {
  let cur = baseReal
  for (const seg of relDir.split('/')) {
    if (!seg) continue
    cur = join(cur, seg)
    const st = lstatOrNull(cur)
    if (st) {
      if (st.isSymbolicLink()) throw new MaterializeError(`目标目录 "${cur}" 是符号链接，拒绝写入（逃逸防护）`)
      if (!st.isDirectory()) throw new MaterializeError(`目标路径 "${cur}" 已存在且不是目录`)
      if (mode) {
        try { chmodSync(cur, mode) } catch { /* 权限位不适用（win32 ACL / 只读盘） */ }
      }
      continue
    }
    mkdirSync(cur, mode ? { mode } : undefined)
    if (mode) {
      try { chmodSync(cur, mode) } catch { /* 权限位不适用 */ }
    }
  }
  return cur
}

/** 写入单个条目：目录逐级校验 + 落盘前缀校验 + 目标非符号链接 */
function writeEntry(baseReal, rel, content, mode) {
  const cut = rel.lastIndexOf('/')
  const dir = cut === -1 ? baseReal : ensureDirPath(baseReal, rel.slice(0, cut), mode ? 0o700 : undefined)
  const target = resolve(join(dir, cut === -1 ? rel : rel.slice(cut + 1)))
  if (target !== baseReal && !target.startsWith(baseReal + sep)) {
    throw new MaterializeError(`落盘路径 "${target}" 逃出技能目录 "${baseReal}"，拒绝写入`)
  }
  const st = lstatOrNull(target)
  if (st) {
    if (st.isSymbolicLink()) throw new MaterializeError(`目标文件 "${target}" 是符号链接，拒绝写入（逃逸防护）`)
    if (st.isDirectory()) throw new MaterializeError(`目标文件 "${target}" 已被同名的目录占用`)
  }
  writeFileSync(target, content, mode ? { mode } : undefined)
  if (mode) {
    try { chmodSync(target, mode) } catch { /* 权限位不适用（win32 ACL） */ }
  }
}

/**
 * 取条目正文：四字段按序取第一个「非空」值（content → text → data → body）。
 * Issue #39：这里**不允许** `?? ''` 兜底——无正文的条目曾经被物化成 0 字节空文件，
 * 而接管 prompt 仍声称「技能已物化」，agent 读到空 SKILL.md 却无从察觉。判空走 `hasBody`
 * 单一口径：空串与缺键同判（QA 复审：三处消费方共用同一谓词），缺正文由调用方显式拒绝。
 */
const pickContent = (holder) => INLINE_CONTENT_KEYS.map((k) => holder[k]).find(hasBody)

const entryBase64 = (holder) => holder.base64 === true || holder.encoding === 'base64' || holder.encoding === 'b64'

/**
 * inline 条目归一：数组形态 `{path, content}` 或「路径→内容」映射。
 * Issue #39：引用形态条目单列成 `{path, ref}`（无正文），由 `collectReferenceEntries` 整包解析，
 * 不再产出 `content: ''` 的空条目；既无正文也无引用键的条目（含显式空串，`hasBody` 单一口径）
 * 带 `missing` 标记，交由调用方拒绝。
 */
function collectInlineEntries(files) {
  const out = []
  if (Array.isArray(files)) {
    for (const raw of files) {
      if (raw == null) continue
      if (typeof raw !== 'object' || Buffer.isBuffer(raw)) {
        out.push({ path: '', content: raw })
        continue
      }
      const path = String(raw.path ?? raw.rel_path ?? raw.filename ?? raw.name ?? '')
      const ref = refKeyOf(raw)
      if (ref) {
        out.push({ path, ref })
        continue
      }
      const content = pickContent(raw)
      out.push({ path, content, base64: entryBase64(raw), missing: !hasBody(content) })
    }
    return out
  }
  if (files && typeof files === 'object') {
    for (const [p, v] of Object.entries(files)) {
      if (v == null) continue
      if (typeof v === 'object' && !Buffer.isBuffer(v)) {
        const ref = refKeyOf(v)
        if (ref) {
          out.push({ path: p, ref })
          continue
        }
        const content = pickContent(v)
        out.push({ path: p, content, base64: entryBase64(v), missing: !hasBody(content) })
      } else {
        out.push({ path: p, content: v, missing: !hasBody(v) })
      }
    }
  }
  return out
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - (22 + 0xffff))
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) return i
  }
  throw new MaterializeError('不是合法的 ZIP（未找到 EOCD 结束记录）')
}

/** 最小 ZIP 解析：EOCD → 中央目录 → local header；仅支持 store(0) / deflate(8) */
function parseZip(buf) {
  const eocd = findEocd(buf)
  const total = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new MaterializeError('压缩包为 zip64（或条目数溢出），当前仅支持标准 ZIP')
  }
  if (cdOffset + cdSize > buf.length) throw new MaterializeError('ZIP 中央目录越界（文件被截断）')

  const entries = []
  let off = cdOffset
  let unpacked = 0
  for (let i = 0; i < total; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== ZIP_CD_SIG) {
      throw new MaterializeError('ZIP 中央目录结构异常')
    }
    const flags = buf.readUInt16LE(off + 8)
    const method = buf.readUInt16LE(off + 10)
    const crcExpected = buf.readUInt32LE(off + 16)
    const csize = buf.readUInt32LE(off + 20)
    const usize = buf.readUInt32LE(off + 24)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const externalAttrs = buf.readUInt32LE(off + 38)
    const localOffset = buf.readUInt32LE(off + 42)
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen)
    off += 46 + nameLen + extraLen + commentLen

    if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) {
      throw new MaterializeError(`条目 "${name}" 使用 zip64 扩展字段，当前仅支持标准 ZIP`)
    }
    if (flags & 0x1) throw new MaterializeError(`条目 "${name}" 已加密，不支持解压`)
    // unix mode 高位标记：符号链接一律拒绝（解压 symlink 即逃逸）
    const unixMode = (externalAttrs >>> 16) & 0xffff
    if ((unixMode & 0xf000) === 0xa000) throw new MaterializeError(`条目 "${name}" 标记为符号链接，拒绝解压（逃逸防护）`)
    if (name.endsWith('/')) continue

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL_SIG) {
      throw new MaterializeError(`条目 "${name}" 的 local header 损坏`)
    }
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
    const dataEnd = dataStart + csize
    if (dataEnd > buf.length) throw new MaterializeError(`条目 "${name}" 数据越界（文件被截断）`)

    // 解压前预检：声明体积超出剩余额度直接拒绝，避免先分配再判超限（防 zip 炸弹）
    const remaining = MAX_UNPACKED_BYTES - unpacked
    if (usize > remaining) {
      throw new MaterializeError(`条目 "${name}" 声明解压后 ${usize} 字节，超出剩余额度（上限 ${MAX_UNPACKED_BYTES} 字节），拒绝物化`)
    }

    const raw = buf.subarray(dataStart, dataEnd)
    let data
    if (method === 0) {
      if (csize !== usize) throw new MaterializeError(`条目 "${name}" store 长度不一致（压缩 ${csize} / 声明 ${usize}），包已损坏`)
      data = Buffer.from(raw)
    } else if (method === 8) {
      try {
        // maxOutputLength 硬顶剩余额度：即使 usize 谎报，inflate 也不会突破全局上限
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, remaining) })
      } catch (e) {
        throw new MaterializeError(`条目 "${name}" deflate 解压失败：${toReason(e)}`)
      }
    } else {
      throw new MaterializeError(`条目 "${name}" 使用不支持的压缩方式 ${method}（仅 store/deflate）`)
    }
    if (data.length !== usize) {
      throw new MaterializeError(`条目 "${name}" 解压长度 ${data.length} 与声明 ${usize} 不一致（包损坏/截断），拒绝物化`)
    }
    if (crc32(data) !== crcExpected) throw new MaterializeError(`条目 "${name}" CRC 校验失败（包损坏/截断），拒绝物化`)
    unpacked += data.length
    if (unpacked > MAX_UNPACKED_BYTES) throw new MaterializeError('解压后体积超限，拒绝物化')
    entries.push({ path: name, content: data })
  }
  if (entries.length > MAX_ASSET_FILES) throw new MaterializeError(`条目数超过上限 ${MAX_ASSET_FILES}，拒绝物化`)
  return entries
}

/** 下载超时信号：`AbortSignal.timeout` 不可用时退回无信号（不因缺能力就拒绝物化） */
function fetchTimeoutSignal(opts) {
  const ms = fetchTimeoutMsOf(opts)
  try {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
  } catch {
    return undefined
  }
}

/** 拉取 zip 字节：HTTP/空包/体积上限三处前置拒绝，错误信息带状态码供渲染透出 */
async function fetchZipBytes(url, fetchImpl, opts = {}) {
  if (typeof fetchImpl !== 'function') throw new MaterializeError('当前运行环境无 fetch 实现，无法下载技能 zip')
  const signal = fetchTimeoutSignal(opts)
  let res
  try {
    res = await fetchImpl(url, signal ? { signal } : undefined)
  } catch (e) {
    throw new MaterializeError(`技能 zip 下载失败：${toReason(e)}`)
  }
  if (!res || typeof res !== 'object') throw new MaterializeError('技能 zip 下载返回不可识别')
  if (res.ok === false || (typeof res.status === 'number' && (res.status < 200 || res.status >= 300))) {
    throw new MaterializeError(`技能 zip 下载失败：HTTP ${res.status ?? '未知'}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (!buf.length) throw new MaterializeError('技能 zip 为空（0 字节）')
  if (buf.length > MAX_ZIP_BYTES) throw new MaterializeError(`技能 zip 超过 ${MAX_ZIP_BYTES} 字节上限`)
  return buf
}

/** 解包 → 条目：体积/结构校验走 `parseZip`，平台 `<skill>/` 顶层前缀全条目同前缀才剥离 */
function parseZipBuffer(buf, name) {
  const entries = parseZip(buf)
  const prefix = `${name}/`
  return entries.every((e) => e.path.startsWith(prefix)) ? entries.map((e) => ({ ...e, path: e.path.slice(prefix.length) })) : entries
}

async function collectZipEntries(asset, opts, name) {
  const url = String(asset.zip_url ?? asset.zipUrl ?? '').trim()
  if (!url) return null
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  return parseZipBuffer(await fetchZipBytes(url, fetchImpl, opts), name)
}

/** 默认下载通道：契约端点 `GET /api/skills/by-id/{skill_id}/download`（懒加载 api.mjs，单测可整体注入替换） */
const defaultSkillDownload = async (skillId, repoKey, env, timeoutMs) => {
  const mod = await import('./api.mjs')
  return mod.api.skillDownload(skillId, repoKey, env, timeoutMs)
}

/** 下载端点响应归一：短签 URL（`{url}`/`{download_url}`/裸字符串）或直接二进制 zip */
function zipSourceOf(payload) {
  if (Buffer.isBuffer(payload)) return { buf: payload }
  if (payload instanceof Uint8Array) return { buf: Buffer.from(payload) }
  const url = typeof payload === 'string' ? payload : (payload && typeof payload === 'object' ? (payload.url ?? payload.download_url ?? payload.downloadUrl) : '')
  return isHttpUrl(url) ? { url: String(url).trim() } : {}
}

/**
 * Issue #39 · 引用形态解析（方案 B）：把 `__obs_key__` 换成可拉取的 zip，再走统一解包路径。
 * 解析顺序（都不命中即抛错，由调用方降级 failed）：
 *   ① 资产内显式 URL：引用键本身是 http(s)，或 `zip_url`/`download_url`（平台已把引用转成短签 URL 的下发形态）
 *   ② 契约下载端点：`skill_id`（`skillId`/资产内 `id` 兜底）→ `GET /api/skills/by-id/{id}/download`
 *      （OBS 形态返回 `{url, expires_in}`，其余形态直出 zip 二进制——`zipSourceOf` 两分支均可达）。
 *      端点调用与 zip 拉取共用 `fetchTimeoutMs` 单旋钮（缺省 15s）。
 * 客户端始终不直接解析 OBS 对象（不持 OBS 凭据，也不耦合桶策略）。
 */
async function collectReferenceEntries(asset, refs, opts, name) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  const directUrl = refs.map((r) => r.ref).find(isHttpUrl)
    || ['zip_url', 'zipUrl', 'download_url', 'downloadUrl'].map((k) => asset[k]).map((v) => (typeof v === 'string' ? v.trim() : '')).find(isHttpUrl)
  if (directUrl) return parseZipBuffer(await fetchZipBytes(directUrl, fetchImpl, opts), name)

  const rawId = asset.skill_id ?? asset.skillId ?? asset.id
  const skillId = rawId === undefined || rawId === null ? '' : String(rawId).trim()
  if (!skillId) {
    throw new MaterializeError('资产未给出可解析标识（无 skill_id、无 zip_url/download_url，引用键仅为 OBS key）')
  }
  const download = opts.skillDownload || defaultSkillDownload
  const payload = await download(skillId, opts.repo, opts.env, fetchTimeoutMsOf(opts))
  const from = zipSourceOf(payload)
  if (from.buf) return parseZipBuffer(from.buf, name)
  if (from.url) return parseZipBuffer(await fetchZipBytes(from.url, fetchImpl, opts), name)
  throw new MaterializeError('技能下载端点未返回可用的 zip（既无 url 也非二进制流）')
}

/**
 * 物化 `assets.skill` 到 `<cwd>/.grape-takeover-skills/<skill>/`。
 *
 * @param {object|null|undefined} skill 平台下发的 `bundle.assets.skill`（`skill`/`name` + `files` 或 `zip_url`）
 * @param {string} cwd 工作目录（Issue #37：`args.workspace` > `bundle.workspace.cwd_hint` > `process.cwd()` 解析出的本地路径）
 * @param {{fetchImpl?: Function, skillDownload?: Function, repo?: string, env?: object, fetchTimeoutMs?: number}} [options]
 *   可注入 fetch（单测与超时）、技能下载通道（单测替换 `GET /api/skills/by-id/{id}/download`）、
 *   仓库上下文（下载端点的 repo 过滤）与 env（技能名回退 GRAPE_BOUND_SKILL）
 * @returns {Promise<{status: 'ok'|'legacy'|'failed', skill: string, path: string, fileCount: number, hasReferences: boolean, source: 'inline'|'zip'|'reference'|'', reason: string}>}
 */
export async function materializeSkillAssets(skill, cwd, options = {}) {
  const opts = options || {}
  const env = opts.env || process.env || {}
  const asset = skill && typeof skill === 'object' ? skill : null

  if (!asset) {
    const fallback = validateSkillName(env.GRAPE_BOUND_SKILL)
    return emptyResult('legacy', {
      skill: fallback.ok ? fallback.name : '',
      reason: '平台未下发 assets.skill（legacy 接管包）：本次未物化技能，SKILL.md 需按 env.GRAPE_BOUND_SKILL 自行获取',
    })
  }

  const nameCheck = validateSkillName(asset.skill ?? asset.name ?? env.GRAPE_BOUND_SKILL)
  if (!nameCheck.ok) return failed(nameCheck.reason)
  const name = nameCheck.name

  const collected = collectInlineEntries(asset.files ?? null)
  const refs = collected.filter((e) => e.ref)
  let entries = []
  let source = ''
  if (refs.length) {
    // Issue #39：只要有引用条目，整包都走引用解析——同批 inline 条目只是占位，落盘即半份技能
    try {
      entries = await collectReferenceEntries(asset, refs, opts, name)
    } catch (e) {
      return failed(`${REFERENCE_FORM_HINT}（引用键 ${refs[0].ref || '(未命名)'}；${toReason(e)}）`, name)
    }
    source = 'reference'
  } else {
    const missing = collected.find((e) => e.missing)
    if (missing) {
      return failed(`条目 "${missing.path || '(未命名)'}" 既无内容（content/text/data/body）也无引用键，拒绝物化成空文件`, name)
    }
    entries = collected
    if (entries.length) source = 'inline'
  }

  if (!entries.length) {
    try {
      entries = await collectZipEntries(asset, opts, name)
    } catch (e) {
      return failed(`技能包解析失败：${toReason(e)}`, name)
    }
    if (entries && entries.length) source = 'zip'
  }
  if (!entries || !entries.length) {
    return failed(
      asset.files == null
        ? 'assets.skill 既无 files 也无 zip_url（无内容可物化）'
        : 'assets.skill.files 形态不可识别或为空（需条目数组或「路径→内容」映射）',
      name,
    )
  }

  // 两段式：先校验全部条目路径（失败即返回，盘上零副作用），再落盘
  const checked = []
  try {
    for (const entry of entries) {
      const chk = checkEntryPath(entry.path)
      if (!chk.ok) throw new MaterializeError(chk.reason)
      checked.push({ ...entry, rel: chk.rel, isDir: chk.isDir })
    }
  } catch (e) {
    return failed(toReason(e), name)
  }

  const baseDir = resolve(String(cwd || process.cwd()))
  let root
  try {
    root = prepareRoot(baseDir)
  } catch (e) {
    return failed(toReason(e), name)
  }
  const rootReal = root.rootReal

  const targetDir = join(rootReal, name)
  const existing = lstatOrNull(targetDir)
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    return failed(`目标目录 "${targetDir}" 是符号链接或非目录，拒绝写入`, name)
  }
  const createdByUs = !existing
  let fileCount = 0
  let hasReferences = false
  try {
    if (createdByUs) mkdirSync(targetDir)
    for (const entry of checked) {
      if (entry.isDir) {
        ensureDirPath(targetDir, entry.rel)
        continue
      }
      const raw = entry.content
      // Issue #39：正文缺失在这里也必须炸——`?? ''` 会静默写 0 字节文件，正是本缺陷的根因行为。
      // 判空走 hasBody 单一口径（QA 复审）：显式空串与缺键同判，三处消费方不漂移。
      if (!hasBody(raw)) throw new MaterializeError(`条目 "${entry.rel}" 无内容，拒绝物化成空文件`)
      const content = entry.base64 ? Buffer.from(String(raw), 'base64') : raw
      writeEntry(targetDir, entry.rel, content)
      fileCount += 1
      if (/(^|\/)references\//.test(entry.rel)) hasReferences = true
    }
  } catch (e) {
    // 半成品清理：只删本次新建的目标目录，不动上一轮已成功的物化结果（幂等覆盖语义）
    if (createdByUs) {
      try {
        rmSync(targetDir, { recursive: true, force: true })
      } catch {
        /* 清理失败不改变失败结论 */
      }
      if (root.created) {
        try {
          rmSync(rootReal, { recursive: false, force: true })
        } catch {
          /* 根目录非空（并发物化）时保留，不改变失败结论 */
        }
      }
    }
    return failed(toReason(e), name)
  }

  return { status: 'ok', skill: name, path: targetDir, fileCount, hasReferences, source, reason: '' }
}

/* ── Issue #53：assets.scripts 与 env.GRAPE_SESSION_TOKEN 真实落盘 ──────────────── */

const SCRIPT_CONTENT_KEYS = ['content', 'script', 'text', 'body']
const MAX_SCRIPT_BYTES = 1024 * 1024

const fillCwd = (text, cwd) => String(text ?? '').replaceAll('{{CWD}}', cwd)

/**
 * 平台脚本条目的权限位：显式 mode（字符串 "755" / 数字 0o755 / 数字 600）单一口径解析；
 * exec=true 视为可执行。数字若落在 0..0o777 视为已解析的权限掩码（0o755=493），
 * 超出该范围且为八进制数字形态（如 600/755）按八进制权限位解释——{mode:600} 不得被判成可执行。
 */
function scriptModeOf(entry) {
  if (entry?.exec === true) return 0o700
  const raw = entry?.mode
  let num = NaN
  if (typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw)) {
    num = raw >= 0 && raw <= 0o777 ? raw : (/^[0-7]+$/.test(String(raw)) ? Number.parseInt(String(raw), 8) : NaN)
  } else if (typeof raw === 'string' && /^[0-7]{3,4}$/.test(raw.trim())) {
    num = Number.parseInt(raw.trim(), 8)
  }
  const exec = Number.isFinite(num) && (num & 0o111) !== 0
  return exec ? 0o700 : 0o600
}

/**
 * scripts 条目归一：数组形态 `{filename|name, content|script|text}` / 字符串数组 /
 * 「路径→内容」映射。缺 filename 的条目显式失败（不猜扩展名、不静默丢弃）。
 */
function collectScriptEntries(scripts) {
  const out = []
  const push = (filename, holder) => {
    const content = typeof holder === 'string'
      ? holder
      : SCRIPT_CONTENT_KEYS.map((k) => holder?.[k]).find(hasBody)
    out.push({ filename: String(filename ?? ''), content, mode: scriptModeOf(typeof holder === 'object' ? holder : {}) })
  }
  if (typeof scripts === 'string') push('', scripts)
  else if (Array.isArray(scripts)) {
    for (const s of scripts) {
      if (s == null) continue
      if (typeof s === 'string') push('', s)
      else push(s.filename ?? s.name ?? s.path ?? '', s)
    }
  } else if (scripts && typeof scripts === 'object') {
    for (const [k, v] of Object.entries(scripts)) {
      if (v == null) continue
      push(k, v)
    }
  }
  return out
}

/**
 * 物化接管脚本到 `<cwd>/.grape-takeover-scripts/`（Issue #53）。
 * 目录 0700、普通脚本 0600、可执行脚本 0700（权限位按当前平台文件系统直接落盘，win32 实机未验证）；
 * 路径逐段校验（复用 checkEntryPath，反斜杠/绝对路径/盘符/上跳一律拒绝）；
 * 失败返回 `status:'failed'` + reason，不抛错。
 * @param {*} scripts 平台下发的 `bundle.assets.scripts` / `bundle.scripts`
 * @param {string} cwd 本地工作区
 * @returns {Promise<{status:'ok'|'skipped'|'failed', dir:string, files:Array<{path:string, mode:string}>, fileCount:number, reason:string}>}
 */
export async function materializeTakeoverScripts(scripts, cwd) {
  const collected = collectScriptEntries(scripts)
  if (!collected.length) {
    return { status: 'skipped', dir: '', files: [], fileCount: 0, reason: '平台未下发 assets.scripts，本次未物化脚本' }
  }
  const missingName = collected.find((e) => !e.filename.trim())
  if (missingName) {
    return { status: 'failed', dir: '', files: [], fileCount: 0, reason: '脚本条目缺少 filename/name，无法确定落盘文件名，拒绝物化', reason_code: 'scripts_path_invalid' }
  }
  const baseDir = resolve(String(cwd || process.cwd()))
  const checked = []
  for (const entry of collected) {
    const chk = checkEntryPath(entry.filename)
    if (!chk.ok || chk.isDir) {
      return {
        status: 'failed', dir: '', files: [], fileCount: 0,
        reason: chk.ok ? `脚本条目 "${entry.filename}" 是目录条目，拒绝物化` : chk.reason,
        reason_code: 'scripts_path_invalid',
      }
    }
    if (!hasBody(entry.content)) {
      return { status: 'failed', dir: '', files: [], fileCount: 0, reason: `脚本条目 "${entry.filename}" 无内容，拒绝物化成空文件`, reason_code: 'scripts_body_missing' }
    }
    const rendered = fillCwd(Buffer.isBuffer(entry.content) ? entry.content.toString('utf8') : String(entry.content), baseDir)
    if (/\{\{CWD\}\}/.test(rendered)) {
      return { status: 'failed', dir: '', files: [], fileCount: 0, reason: `脚本条目 "${entry.filename}" 残留未渲染的 {{CWD}} 占位符，拒绝落盘`, reason_code: 'scripts_cwd_unrendered' }
    }
    const content = Buffer.from(rendered, 'utf8')
    if (content.length > MAX_SCRIPT_BYTES) {
      return { status: 'failed', dir: '', files: [], fileCount: 0, reason: `脚本条目 "${entry.filename}" 超过 ${MAX_SCRIPT_BYTES} 字节上限`, reason_code: 'scripts_too_large' }
    }
    checked.push({ ...entry, rel: chk.rel, content })
  }

  let root
  try {
    root = prepareRoot(baseDir, SCRIPTS_DIRNAME)
  } catch (e) {
    return { status: 'failed', dir: '', files: [], fileCount: 0, reason: toReason(e), reason_code: 'scripts_dir_conflict' }
  }
  const dir = root.rootReal
  // 脚本不含凭据，但同样不该被 `git add -A` 带进提交：与 token 同一排除通道，失败仅告警。
  let gitIgnore
  try {
    gitIgnore = ensureLocalOnlyIgnored(baseDir, `${SCRIPTS_DIRNAME}/`, { strict: false })
  } catch (e) {
    gitIgnore = { is_git: false, excluded: false, warning: toReason(e), ...(e?.gitIgnore || {}) }
  }
  const files = []
  try {
    try { chmodSync(dir, 0o700) } catch { /* win32 无 POSIX mode */ }
    for (const entry of checked) {
      writeEntry(dir, entry.rel, entry.content, entry.mode)
      files.push({ path: join(dir, ...entry.rel.split('/')), mode: entry.mode === 0o700 ? '0700' : '0600' })
    }
  } catch (e) {
    // 半成品清理：只删本次新建的根目录，不动既有物化结果
    if (root.created) {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不改变失败结论 */ }
    }
    return { status: 'failed', dir: '', files: [], fileCount: 0, reason: toReason(e), reason_code: failureReasonCode(e) }
  }
  return { status: 'ok', dir, files, fileCount: files.length, git_ignore: gitIgnore, reason: '' }
}

/**
 * 把工作区本地产物（凭据文件 / 脚本目录）按仓根锚定写入 git exclude 并用真实语义 `check-ignore` 复核，
 * 不得被 `git add -A` 带进提交（与 #31 的 askpass 同一安全口径）。非 git 工作区跳过。
 * 判据/规则锚定/已跟踪检测/exclude 定位/复核统一委托 `src/git-ignore.mjs`（与 tools.mjs 单源）：
 * 已跟踪路径（ignore 规则不保护）→ fail-closed，提示 `git rm --cached`。
 * `strict`：凭据写盘必须能确认排除（失败即抛 MaterializeError）；脚本目录不带凭据，失败降级为告警。
 */
function ensureLocalOnlyIgnored(baseDir, rel, { strict = true } = {}) {
  const localRel = String(rel || '').replace(/\/+$/, '')
  try {
    const result = ensureIgnored(baseDir, rel, { strict })
    if (result?.warning) return { ...result, warning: `无法确认 ${localRel} 已被 git 排除（${result.warning}）` }
    return result
  } catch (e) {
    if (!(e instanceof GitIgnoreError)) throw e
    const err = new MaterializeError(`无法确认 ${localRel} 已被 git 排除（${e.message}），拒绝落盘凭据`)
    // 保留排除门元数据（is_git / rule / exclude_path）：失败结果不得误报 is_git:false
    if (e.gitIgnore) err.gitIgnore = e.gitIgnore
    // R3：保留 cause + 显式标记，使 failureReasonCode 在包装后仍能产出 git_check_ignore_failed
    err.cause = e
    err.gitIgnoreError = true
    throw err
  }
}

/** 自定义 GRAPE_AUTH_FILE 的中间目录逐段校验：已存在段必须是真实目录（拒符号链接/落盘逃逸） */
function assertNoSymlinkParents(baseDir, rel) {
  const segments = String(rel || '').split('/').filter(Boolean)
  segments.pop()
  let cur = resolve(baseDir)
  for (const seg of segments) {
    cur = join(cur, seg)
    const st = lstatOrNull(cur)
    if (!st) break
    if (st.isSymbolicLink()) throw new MaterializeError(`凭据父目录 "${cur}" 是符号链接，拒绝写入（逃逸防护）`)
    if (!st.isDirectory()) throw new MaterializeError(`凭据父路径 "${cur}" 已存在且不是目录`)
  }
}

/**
 * 物化接管凭据到 `<cwd>/.grape-takeover-token`（Issue #53）：0600、JSON 形态
 * `{token, base_url}`（可被 `GRAPE_AUTH_FILE` 直接指向的 auth 文件），返回值只给路径/权限
 * 与 `env.GRAPE_AUTH_FILE`，**从不回显 token 明文**。
 * 目标为符号链接、git 排除无法确认、或写盘失败一律 `status:'failed'` + reason，不抛错。
 * @param {string} token `bundle.env.GRAPE_SESSION_TOKEN`（本次接管签发的 tko_）
 * @param {string} cwd 本地工作区
 * @param {{baseUrl?: string}} [options]
 */
export async function materializeTakeoverToken(token, cwd, options = {}) {
  const opts = options || {}
  const value = String(token ?? '').trim()
  if (!value) {
    return {
      status: 'skipped', path: '', mode: '', env: {}, git_ignore: { is_git: false, excluded: false },
      reason: '平台未下发 env.GRAPE_SESSION_TOKEN，本次未落盘接管凭据',
    }
  }
  const baseDir = resolve(String(cwd || process.cwd()))
  // 平台下发的 bundle.env.GRAPE_AUTH_FILE 指向工作区内时沿用该路径（#37 口径：{{CWD}} 用本地 workspace
  // 渲染；仅接受解析后仍在工作区内的相对/绝对路径，上跳/盘符/符号链接一律拒绝并退回默认文件名）。
  let target = join(baseDir, TAKEOVER_TOKEN_FILENAME)
  let tokenRel = TAKEOVER_TOKEN_FILENAME
  const wanted = String(opts.authFile ?? '').trim()
  if (wanted) {
    const expanded = wanted.replaceAll('{{CWD}}', baseDir)
    const chk = checkEntryPath(expanded)
    const abs = isAbsolute(expanded) ? resolve(expanded) : (chk.ok ? resolve(baseDir, expanded) : '')
    if (abs && abs !== resolve(baseDir) && (abs === resolve(baseDir, tokenRel) || abs.startsWith(resolve(baseDir) + sep))) {
      target = abs
      tokenRel = abs.slice(resolve(baseDir).length + 1).split(sep).join('/')
    }
  }
  const fail = (reason, gitMeta = {}, reasonCode = 'unclassified') => ({ status: 'failed', path: '', mode: '', env: {}, git_ignore: { is_git: false, excluded: false, ...gitMeta }, reason, reason_code: reasonCode })
  try {
    if (existsSync(baseDir) && !lstatOrNull(baseDir)?.isDirectory()) {
      return fail(`工作区 "${baseDir}" 已存在但不是目录，拒绝落盘凭据`, {}, 'path_not_writable')
    }
    const st = lstatOrNull(target)
    if (st) {
      if (st.isSymbolicLink()) return fail(`凭据文件 "${target}" 是符号链接，拒绝写入（逃逸防护）`, {}, 'token_path_symlink')
      if (st.isDirectory()) return fail(`凭据文件 "${target}" 已被同名目录占用`, {}, 'token_path_is_dir')
    }
    assertNoSymlinkParents(baseDir, tokenRel)
    let gitIgnore
    try {
      gitIgnore = ensureLocalOnlyIgnored(baseDir, tokenRel)
    } catch (e) {
      return fail(toReason(e), e?.gitIgnore || {}, failureReasonCode(e))
    }
    mkdirSync(baseDir, { recursive: true })
    mkdirSync(dirname(target), { recursive: true })
    const payload = `${JSON.stringify({ token: value, base_url: String(opts.baseUrl ?? '').trim() })}\n`
    writeFileSync(target, payload, { mode: 0o600 })
    let permNote = ''
    try { chmodSync(target, 0o600) } catch {
      // win32 无 POSIX 权限位：0600 无法落地，降级为可执行 ACL 说明（不改变 ok 结论）
      if (process.platform === 'win32') permNote = `win32 无 POSIX 权限位：用 icacls "${target}" /inheritance:r /grant:r "%USERNAME%:F" 限制为仅当前用户可读写`
    }
    return {
      status: 'ok', path: target, mode: '0600', env: { GRAPE_AUTH_FILE: target }, git_ignore: gitIgnore, reason: '', perm_note: permNote,
    }
  } catch (e) {
    return fail(toReason(e), {}, failureReasonCode(e))
  }
}