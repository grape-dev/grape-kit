import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOL_NAMES } from '../src/tools.mjs'
import { DEFAULT_BASE_URL } from '../src/api.mjs'

/* ── Issue #17 / CONTRIBUTING §7：用户可见变更必须双语 README + CHANGELOG Unreleased 同 PR 同步 ── */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (f) => readFileSync(join(ROOT, f), 'utf8')

/** 截取某二级/三级标题节（到下一个同级或更高级标题为止），避免跨节误匹配 */
function sectionOf(md, title) {
  const at = md.indexOf(`### ${title}`)
  if (at === -1) return ''
  const rest = md.slice(at)
  const nl = rest.indexOf('\n')
  if (nl === -1) return rest
  const next = rest.slice(nl + 1).search(/^#{2,3} /m)
  return next === -1 ? rest : rest.slice(0, nl + 1 + next)
}

test('README 双语 WorkBuddy 节：不再要求手动「信任」，改为重启宿主会话', () => {
  const en = sectionOf(read('README.md'), 'WorkBuddy')
  const zh = sectionOf(read('README.zh.md'), 'WorkBuddy')
  assert.ok(en && zh, '双语 README 均应保留 WorkBuddy 节')
  // 实测 spawn 调用无需授权：旧文案「信任一次」必须消失，否则用户多做一个无用动作
  assert.doesNotMatch(en, /Trust the connector once/i, '英文 README 不得再要求手动信任')
  assert.doesNotMatch(zh, /需在 WorkBuddy 手动「信任」一次/, '中文 README 不得再要求手动信任一次')
  assert.match(en, /restart the host session/i, '英文 README 应给出实测准确的生效方式')
  assert.match(zh, /重启宿主会话/, '中文 README 应给出实测准确的生效方式')
})

test('README 双语补齐 intro 子命令与安装后能力菜单说明（intro 不接收 --target）', () => {
  const en = read('README.md')
  const zh = read('README.zh.md')
  for (const [name, md, mapWord] of [['README.md', en, /capability map/i], ['README.zh.md', zh, /能力地图/]]) {
    assert.match(md, /grape-kit intro/, `${name} 应给出 intro 用法`)
    assert.match(md, mapWord, `${name} 应说明安装结束会打印能力菜单`)
    const intro = sectionOf(md, name === 'README.md' ? 'Capability map after install (`intro`)' : '装完看能力地图（intro）')
    assert.ok(intro, `${name} 应有 intro 小节`)
    assert.match(intro, /--target/, `${name} 的 intro 小节应说明 intro 不收 --target，避免用户误用`)
  }
})

test('README 双语单测计数不写死：以 npm test 实际输出为准（双语同口径，CONTRIBUTING §6）', () => {
  const enLine = read('README.md').split('\n').find((l) => l.includes('npm test')) || ''
  const zhLine = read('README.zh.md').split('\n').find((l) => l.includes('npm test')) || ''
  assert.ok(enLine, 'README.md 开发与测试节应保留 npm test 说明')
  assert.ok(zhLine, 'README.zh.md 开发与测试节应保留 npm test 说明')
  assert.doesNotMatch(enLine, /#\s*\d+\s+unit tests/, '英文版不得写死单测数（每个 PR 都会变）')
  assert.doesNotMatch(zhLine, /#\s*\d+\s*个单测/, '中文版不得写死单测数（每个 PR 都会变）')
  assert.match(enLine, /count printed by the run|as reported by the run|actual run output/i, '英文版应改为以实际输出为准的口径')
  assert.match(zhLine, /实际输出|本次运行/, '中文版应改为以实际输出为准的口径')
})

test('CHANGELOG 保留 Unreleased 段（下一周期入口），候选节 0.5.2-next.0 置于已发布节之前，0.5.0 发布节覆盖 #26 五宿主 / #20 场景技能 / #27 自管理工具批', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## Unreleased$/m)
  assert.ok(at >= 0, 'CHANGELOG.md 必须保留 ## Unreleased 段（CONTRIBUTING §7）')
  const firstVersion = md.search(/^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(/m)
  assert.ok(at < firstVersion, 'Unreleased 段应排在版本节之前')
  const unreleasedBody = md.slice(at, firstVersion)
  assert.ok(
    !/^- \S/m.test(unreleasedBody) || /### (Added|Changed|Fixed)/.test(unreleasedBody),
    'Unreleased 段有条目时必须按 Added/Changed/Fixed 归类（发版后允许空段）',
  )
  // 0.6.0 是 stable 转正节（0.5.5-rc 候选 + dev Unreleased 载荷合并），排在 Unreleased 之后、全部历史节之前
  // 发布史倒序：0.6.0 在首位，0.5.5-rc 候选节保留其后，0.5.4 紧随其后（发布史不删）
  assert.match(md.slice(firstVersion, firstVersion + 50), /^## 0\.6\.1-next\.2 \(2026-12-31\)/, '首个版本节应为 next 候选节 0.6.1-next.2 (2026-12-31)')
  const at0611 = md.search(/^## 0\.6\.1-next\.1 \(2026-12-28\)/m)
  assert.ok(at0611 > firstVersion, 'next 候选节 0.6.1-next.1 应保留在 0.6.1-next.2 之后（发布史不删）')
  const at0610 = md.search(/^## 0\.6\.1-next\.0 \(2026-12-25\)/m)
  assert.ok(at0610 > at0611, 'next 候选节 0.6.1-next.0 应保留在 0.6.1-next.1 之后（发布史不删）')
  const at060 = md.search(/^## 0\.6\.0 \(2026-12-25\)/m)
  assert.ok(at060 > firstVersion, 'stable 节 0.6.0 应保留在 0.6.1-next.0 之后（发布史不删）')
  const at055rc = md.search(/^## 0\.5\.5-rc \(2026-12-22\)/m)
  assert.ok(at055rc > firstVersion, '候选节 0.5.5-rc 应保留在 0.6.0 之后（发布史不删）')
  const at054 = md.search(/^## 0\.5\.4 \(2026-12-21\)/m)
  assert.ok(at054 > at055rc, 'stable 节 0.5.4 应保留在 0.5.5-rc 之后（发布史不删）')
  const at053 = md.search(/^## 0\.5\.3 \(2026-12-09\)/m)
  assert.ok(at053 > firstVersion, 'stable 节 0.5.3 应保留在 0.5.4 之后（发布史不删）')
  const atNext30 = md.search(/^## 0\.5\.3-next\.0 \(2026-12-02\)/m)
  assert.ok(atNext30 > firstVersion, '候选节 0.5.3-next.0 应保留在 next.1 之后（发布史不删）')
  const at052 = md.search(/^## 0\.5\.2 \(2026-11-26\)/m)
  assert.ok(at052 > atNext30, 'stable 节 0.5.2 应保留在候选节之后（发布史不删）')
  const atNext2 = md.search(/^## 0\.5\.2-next\.2 \(2026-11-26\)/m)
  assert.ok(atNext2 > firstVersion, '候选节 0.5.2-next.2 应保留在 0.5.2 节之后（发布史不删）')
  const at0n1 = md.search(/^## 0\.5\.2-next\.1 \(2026-11-26\)/m)
  assert.ok(at0n1 > firstVersion, '候选节 0.5.2-next.1 应保留在 next.2 节之后（发布史不删）')
  const at0n0 = md.search(/^## 0\.5\.2-next\.0 \(2026-11-26\)/m)
  assert.ok(at0n0 > at0n1, '候选节 0.5.2-next.0 应保留在 next.1 节之后（发布史不删）')
  const at051 = md.search(/^## 0\.5\.1 \(2026-11-25\)/m)
  assert.ok(at051 > at0n0, 'stable 节 0.5.1 应保留在 0.5.2-next.0 节之后（发布史不删）')
  const atNext = md.search(/^## 0\.5\.1-next\.0 \(2026-11-25\)/m)
  assert.ok(atNext > at051, '候选节 0.5.1-next.0 应保留在 0.5.1 节之后（发布史不删）')
  // #26 五宿主 + #20 场景/技能 + #27 自管理工具批已随 0.5.0 发布：候选节上移后按 0.5.0 节锚点取段（不再用 firstVersion 切段）
  const at050 = md.search(/^## 0\.5\.0 \(/m)
  assert.ok(at050 >= 0, 'CHANGELOG 应有 0.5.0 发布节')
  const next = md.slice(at050 + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at050) : md.slice(at050, at050 + 1 + next)
  assert.match(body, /### (Added|Changed|Fixed)/, '0.5.0 发布节必须按 Added/Changed/Fixed 归类')
  for (const [re, what] of [
    [/`SUPPORTED_TARGETS` 由 5 扩到 10/, '#26 五宿主扩容（--target 全量 10）'],
    [/`codex` \/ `openclaw` \/ `hermes` \/ `atomcode` \/ `trae`/, '#26 五宿主逐一登记'],
    [/grape_set_repo_scene/, '#20 仓库默认场景工具'],
    [/grape_upload_skill/, '#20 技能上传工具'],
    [/创建场景副本/, '#20 apply_scene 市场副本通道'],
    [/仅项目级语义/, '#26 trae 项目级闸门'],
    [/自管理五工具（Issue #27，工具面 39 → 48）/, '#27 自管理五工具'],
    [/`src\/lifecycle\.mjs` 自管理核心/, '#27 自管理核心模块'],
  ]) {
    assert.match(body, re, `0.5.0 发布节应记录 ${what} 变更`)
  }
  // 历史发布节的覆盖断言不因新版本上移而丢失：#21 dsh 仍在 0.4.0 发布节
  const at040 = md.search(/^## 0\.4\.0 \(/m)
  assert.ok(at040 >= 0, 'CHANGELOG 应有 0.4.0 发布节')
  const next040 = md.slice(at040 + 1).search(/^## /m)
  const body040 = next040 === -1 ? md.slice(at040) : md.slice(at040, at040 + 1 + next040)
  assert.match(body040, /### (Added|Changed|Fixed)/, '0.4.0 发布节必须按 Added/Changed/Fixed 归类')
  for (const [re, what] of [
    [/install --target dsh/, '#21 dsh 托管 patch 安装'],
    [/uninstall --target dsh/, '#21 dsh 卸载（只删托管块 + skill 副本）'],
    [/doctor --target dsh/, '#21 dsh 三项检查'],
    [/dsh-mcp-client/, '#21 dsh-mcp-client 依赖'],
    [/托管块/, '#21 托管块'],
    [/detect/, '#21 detect 把 ~/.dsh 纳入自动检测'],
    [/不完整/, '#21 QA 写入安全：不完整托管块拒写'],
    [/映射形状/, '#21 QA 写入安全：映射形状拒写'],
    [/逐字节/, '#21 QA 往返保真：逐字节还原'],
  ]) {
    assert.match(body040, re, `0.4.0 发布节应记录 ${what} 变更`)
  }
  // 历史发布节的覆盖断言不因新版本上移而丢失：#19 仍在 0.3.10 发布节
  const at0310 = md.search(/^## 0\.3\.10 \(/m)
  assert.ok(at0310 >= 0, 'CHANGELOG 应有 0.3.10 发布节')
  const next0310 = md.slice(at0310 + 1).search(/^## /m)
  const body0310 = next0310 === -1 ? md.slice(at0310) : md.slice(at0310, at0310 + 1 + next0310)
  assert.match(body0310, /### (Added|Changed|Fixed)/, '0.3.10 发布节必须按 Added/Changed/Fixed 归类')
  for (const [re, what] of [
    [/派发指针只认 `next_seq`|`next_seq`[^\n]*派发指针/, '#19 派发指针只认 next_seq'],
    [/pending_dispatch|待派发/, '#19 待派发标记'],
    [/交回未成功/, '#19 交回未成功不派发'],
    [/白名单外/, '#19 白名单外节点名不改写'],
    [/缺事件 `seq`|派发未证实/, '#19 补发缺 seq 判未证实'],
  ]) {
    assert.match(body0310, re, `0.3.10 发布节应记录 ${what} 变更`)
  }
  // 历史发布节的覆盖断言不因新版本上移而丢失：#17 仍在 0.3.9 发布节
  const at039 = md.search(/^## 0\.3\.9 \(/m)
  const next039 = md.slice(at039 + 1).search(/^## /m)
  const body039 = next039 === -1 ? md.slice(at039) : md.slice(at039, at039 + 1 + next039)
  for (const [re, what] of [
    [/`agent`|agent.*枚举|枚举.*agent/, 'trigger_pipeline agent 参数/枚举'],
    [/`?intro`?/, 'intro 子命令'],
    [/安装.*能力地图|能力地图/, '安装后能力地图/引导'],
    [/getBaseUrl|base_url|baseUrl/, 'doctor base_url 来源展示'],
  ]) {
    assert.match(body039, re, `0.3.9 发布节应记录 ${what} 变更`)
  }
})

/* ── Issue #34：0.5.1-next.0（npm next 通道候选）节载荷覆盖断言 ──
 * 候选节承载 #31/#28/#32/#30/#29 五批载荷；next 通道口径与转正条件写在节内 blockquote
 * （节头不放 dist-tag——changelog.test 的 sections() 只认 `## <version> (<date>)` 严格行）。 */
test('0.5.1-next.0 候选节覆盖 #31 git 写回 / #28 技能物化 / #32 握手 fail-closed / #30 派发判据 / #29 skill detail 直出', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.5\.1-next\.0 \(/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.5.1-next.0 候选节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### (Added|Changed|Fixed)/, '0.5.1-next.0 节必须按 Added/Changed/Fixed 归类')
  assert.match(body, /--tag next/, '0.5.1-next.0 节应写明 npm next 通道口径（latest 仍为 0.5.0）')
  assert.match(body, /转正/, '0.5.1-next.0 节应写明转正 0.5.1 stable 的条件')
  for (const [re, what] of [
    [/grape_git_credential/, '#31 grape_git_credential（tko_ 换一次性本仓券）'],
    [/grape_create_pull/, '#31 grape_create_pull（只建 PR）'],
    [/48→50/, '#31 工具面 48→50'],
    [/\.grape-takeover-skills/, '#28 技能物化目录 .grape-takeover-skills'],
    [/64MB/, '#28 zip 解压 64MB 封顶'],
    [/CRC-32/, '#28 解压后 CRC-32 校验'],
    [/E_CAP_UNSUPPORTED_MULTI_SKILL/, '#32 多技能 fail-closed 稳定错误码'],
    [/skills\.multi/, '#32 skills.multi 判据'],
    [/handoff\.seq>0/, '#30 已派发判据 handoff.seq>0'],
    [/already_dispatched/, '#30 已派发判据 already_dispatched'],
    [/grape_get_skill_detail/, '#29 get_skill_detail 截断修复'],
    [/3000/, '#29 去掉旧的 3000 字截断'],
    [/64KB/, '#29 SKILL.md ≤64KB 全文直出'],
  ]) {
    assert.match(body, re, `0.5.1-next.0 候选节应记录 ${what}`)
  }
})
/* ── Issue #40：0.5.2-next.0（npm next 通道候选）节载荷覆盖断言 ──
 * 候选节承载 #37 三批载荷（workspace 覆盖 / GRAPE_AUTH_FILE 本地化 / 换券会话根单一解析器）；
 * next 通道口径与转正条件写在节内 blockquote（节头不放 dist-tag——changelog.test 的 sections()
 * 只认 `## <version> (<date>)` 严格行）。 */
test('0.5.2-next.0 候选节覆盖 #37 workspace 覆盖 / AUTH_FILE 本地化 / resolveCredentialSessionRoot 换券越界边界', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.5\.2-next\.0 \(/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.5.2-next.0 候选节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### (Added|Changed|Fixed)/, '0.5.2-next.0 节必须按 Added/Changed/Fixed 归类')
  assert.match(body, /--tag next/, '0.5.2-next.0 节应写明 npm next 通道口径（latest 仍为 0.5.1）')
  assert.match(body, /转正/, '0.5.2-next.0 节应写明转正 0.5.2 stable 的条件')
  for (const [re, what] of [
    [/grape_takeover_start/, '#37 takeover_start 新增可选 workspace 入参'],
    [/resolveLocalWorkspace/, '#37 统一解析器 resolveLocalWorkspace'],
    [/workspace_effective/, '#37 返回体 workspace_effective'],
    [/\{\{CWD\}\}/, '#37 {{CWD}} / AUTH_FILE 以本地 workspace 为准'],
    [/GRAPE_AUTH_FILE/, '#37 GRAPE_AUTH_FILE 本地化'],
    [/前缀替换/, '#37 cwd_hint 根内云端路径前缀替换'],
    [/resolveCredentialSessionRoot/, '#37 换券会话根单一解析器'],
    [/越界边界/, '#37 cwd_hint 可信越界边界'],
    [/降级披露/, '#37 本地接管降级披露'],
    [/session_root_note/, '#37 返回 session_root / session_boundary / session_root_note'],
  ]) {
    assert.match(body, re, `0.5.2-next.0 候选节应记录 ${what}`)
  }
})
/* ── Issue #20：凭据优先级链与新命令用法必须双语 README + CHANGELOG 同步 ── */

test('Issue #20 README 双语载明凭据优先级链与 auth init / uninstall --clean-global', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.match(md, /auth init/, `${name} 应载明 auth init 单入口`)
    assert.match(md, /--clean-global/, `${name} 应载明 uninstall --clean-global`)
    assert.match(
      md,
      /GRAPE_API_TOKEN_ONCE[\s\S]{0,240}GRAPE_API_TOKEN[\s\S]{0,240}(GRAPE_AUTH_FILE|config\.json)/,
      `${name} 应列出 runtime > env > file 完整优先级链`,
    )
  }
})

/* ── Issue #27：自管理五工具的三面口径一致（工具面 / README 双语 / CHANGELOG Unreleased） ── */

const LIFECYCLE_TOOL_NAMES = ['grape_kit_version', 'grape_kit_check_update', 'grape_kit_upgrade', 'grape_kit_install', 'grape_kit_uninstall']

test('Issue #27 README 双语：工具数与当前口径一致 + 自管理五工具逐个点名 + 写操作决策门口径', () => {
  for (const [name, md] of [['README.md', read('README.md')], ['README.zh.md', read('README.zh.md')]]) {
    // 工具数取实际注册数（非硬编码）：增删工具时只需同步 README，测试自动跟随
    const n = String(TOOL_NAMES.size)
    assert.ok(
      md.includes(`${n} tools`) || md.includes(`${n} 工具`),
      `${name} 能力总览应为 ${n} 工具（当前注册数）`)
    for (const tool of LIFECYCLE_TOOL_NAMES) {
      assert.ok(md.includes(tool), `${name} 应点名 ${tool}`)
    }
    assert.match(md, /自管理|Self-management/, `${name} 应有自管理能力条目`)
    assert.match(md, /只生成命令|command generation|commands only/i, `${name} 应写明写工具只生成命令、不执行`)
  }
})

test('Issue #27 CHANGELOG 0.5.0 发布节覆盖自管理五工具（Added/Changed 归类）', () => {
  // #27 变更已随 0.5.0 发布：按**发布节**取段（发版后 Unreleased 段为空，按 `## Unreleased` 切段会取到空串）
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.5\.0 \(/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.5.0 发布节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### (Added|Changed)/, '0.5.0 发布节必须按 Added/Changed 归类')
  for (const [re, what] of [
    [/grape_kit_version/, 'grape_kit_version'],
    [/grape_kit_check_update/, 'grape_kit_check_update'],
    [/grape_kit_upgrade/, 'grape_kit_upgrade'],
    [/grape_kit_install/, 'grape_kit_install'],
    [/grape_kit_uninstall/, 'grape_kit_uninstall'],
    [/39\s*→\s*48|48 工具|48 tools/, '工具面 39→48'],
    [/dismiss/, 'dismiss 3 天冷却'],
  ]) {
    assert.match(body, re, `0.5.0 发布节应记录 ${what}`)
  }
})

test('Issue #27 冒烟/巡检脚本的工具数断言与 TOOL_NAMES 同源', () => {
  const n = String(TOOL_NAMES.size)
  assert.ok(read('scripts/smoke.mjs').includes(`!== ${n}`), `smoke 应断言 ${n} 个工具`)
  assert.ok(read('scripts/sweep-0.2.mjs').includes(`=== ${n}`), `sweep 应断言 ${n} 个工具`)
})

/* ── QA 复审（PR #21）S1：CONTRIBUTING 自身也是工具面口径载体，必须与 TOOL_NAMES 实际数量同源 ──
 * 39 → 48 时漏改本文件即失真；断言取实际注册数（非硬编码），后续增删工具时同样自动变红。 */
test('CONTRIBUTING 工具面口径与 TOOL_NAMES 实际数量一致（漏改即失真）', () => {
  const md = read('CONTRIBUTING.md')
  const n = String(TOOL_NAMES.size)
  assert.match(md, new RegExp(`（${n} tools）`), `CONTRIBUTING 开发环境节应写「（${n} tools）」`)
  assert.match(md, new RegExp(`工具数变化（当前 ${n}）`), `CONTRIBUTING §6 应写「工具数变化（当前 ${n}）」`)
  assert.doesNotMatch(md, /（39 tools）/, '不得残留旧口径 39 tools')
  // 同步清单必须把本文件自身算进去，否则「漏改 CONTRIBUTING」永远落在规范文字之外
  assert.match(md, /工具数变化[\s\S]{0,200}CONTRIBUTING\.md/, 'CONTRIBUTING §6 同步清单应包含本文件自身')
})

/* ── QA 第 3 轮（PR #21）S2：贡献流程模板也是工具面口径载体 ──
 * 贡献者照着 PR/Bug 模板跑验证，模板写「期望 39 tools / 136 单测」会让他们把成功运行误判为失败；
 * 单测数不写死（会随每个 PR 漂移），工具数按 TOOL_NAMES 实际数量断言。 */
test('S2 贡献流程模板工具面口径与 TOOL_NAMES 同源（PR 模板 / Bug 模板）', () => {
  const n = String(TOOL_NAMES.size)
  const files = ['.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug_report.md']
  for (const f of files) {
    const md = read(f)
    assert.match(md, new RegExp(`${n} tools`), `${f} 应写「${n} tools」`)
    assert.doesNotMatch(md, /\b39 tools\b/, `${f} 不得残留旧口径 39 tools`)
  }
  const pr = read('.github/PULL_REQUEST_TEMPLATE.md')
  assert.match(pr, /npm ci && npm test/, 'PR 模板仍应给出验证命令')
  assert.doesNotMatch(pr, /期望\s*\d+\s*\/\s*\d+/, 'PR 模板不得写死单测数（按错误期望跑验证会误判失败）')
  const contributing = read('CONTRIBUTING.md')
  for (const f of files) {
    assert.ok(contributing.includes(f), `CONTRIBUTING §6 同步清单应列出 ${f}（否则下次照样漏改）`)
  }
})

/* ── Issue #38（PR #36 QA 硬违规 3）：用户可见行为变化必须双语同步 ──
 * win32 的 `--clean-global` 从「只有 reg delete」变成「注册表 + Git Bash rc 两条通道」，
 * 只写一条通道会让 Windows 用户以为 rc 里的凭据行已被清理（实际留盘）。 */
test('README 双语 --clean-global 说明：Windows 为注册表 + Git Bash rc 两条通道（Issue #38）', () => {
  const en = read('README.md')
  const zh = read('README.zh.md')
  const enLine = en.split('\n').find((l) => l.includes('`--clean-global`') && l.includes('reg delete')) || ''
  const zhLine = zh.split('\n').find((l) => l.includes('`--clean-global`') && l.includes('reg delete')) || ''
  assert.ok(enLine, 'README.md 应在 --clean-global 段说明 Windows 的 reg delete 通道')
  assert.ok(zhLine, 'README.zh.md 应在 --clean-global 段说明 Windows 的 reg delete 通道')
  assert.match(enLine, /Git Bash/i, '英文版须写明 Windows 同时清理 Git Bash 读取的 rc 文件')
  assert.match(enLine, /\.bashrc|rc files/i, '英文版须点名 rc 文件形态')
  assert.match(zhLine, /Git Bash/, '中文版须写明 Windows 同时清理 Git Bash 读取的 rc 文件')
  assert.match(zhLine, /\.bashrc|rc 文件/, '中文版须点名 rc 文件形态')
})

/* ── Issue #53：接管落盘 / 凭据分流 / 只读工具的用户可见口径（双语 README + CHANGELOG） ──
 * 工具数从 50 → 54：README 能力总览、冒烟断言与贡献模板必须同步（漏改即红）。 */

const ISSUE53_TOOLS = ['grape_list_pulls', 'grape_get_pull', 'grape_get_pull_files', 'grape_get_issue_review_result']

test('Issue #53 README 双语：只读四工具逐个点名 + required_auth + 脚本/token 落盘 + 工具数同源', () => {
  const n = String(TOOL_NAMES.size)
  for (const [name, md] of [['README.md', read('README.md')], ['README.zh.md', read('README.zh.md')]]) {
    assert.ok(md.includes(`${n} tools`) || md.includes(`${n} 工具`), `${name} 能力总览应为 ${n} 工具（当前注册数）`)
    for (const tool of ISSUE53_TOOLS) assert.ok(md.includes(tool), `${name} 应点名 ${tool}`)
    assert.match(md, /required_auth/, `${name} 应载明身份错配输出 required_auth`)
    assert.match(md, /\.grape-takeover-token/, `${name} 应载明接管凭据落盘文件`)
    assert.match(md, /\.grape-takeover-scripts/, `${name} 应载明接管脚本落盘目录`)
    assert.match(md, /0700|0600/, `${name} 应载明脚本/凭据权限位`)
  }
})

test('Issue #53 插件清单 / 集成 README 工具面与 TOOL_NAMES 同源（manifest 不得残留 50）', () => {
  const n = String(TOOL_NAMES.size)
  const checks = [
    ['plugin.json', new RegExp(`\\b${n} MCP tools\\b`)],
    ['integrations/atomcode/.atomcode-plugin/marketplace.json', new RegExp(`\\b${n} 个 MCP 工具`)],
    ['integrations/atomcode/plugins/grape-kit/plugin.json', new RegExp(`\\b${n} MCP tools\\b`)],
    ['integrations/atomcode/plugins/grape-kit/README.md', new RegExp(`\\b${n} 工具`)],
  ]
  for (const [f, re] of checks) {
    const text = read(f)
    assert.match(text, re, `${f} 工具面应为 ${n}`)
    assert.doesNotMatch(text, /50 MCP tools|50 个 MCP 工具|50 工具/, `${f} 不得残留旧口径 50`)
  }
})

test('Issue #53 CHANGELOG 0.5.3 节覆盖落盘 / 凭据分流 / 只读工具（Added 归类）', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.5\.3 \(2026-12-09\)$/m)
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### Added/, '0.5.3 节应按 Added 归类')
  for (const [re, what] of [
    [/\.grape-takeover-token/, '#53 接管凭据落盘'],
    [/\.grape-takeover-scripts/, '#53 接管脚本落盘'],
    [/required_auth/, '#53 身份错配 required_auth'],
    [/50→54/, '#53 工具面 50→54'],
    [/grape_get_issue_review_result/, '#53 QA 结论只读工具'],
    [/不新增写 PR/, '#53 不扩大写 PR 能力'],
  ]) {
    assert.match(body, re, `0.5.3 节应记录 ${what}`)
  }
})

/* ── QA 第 5 轮（PR #61）：docs/ 也是工具面与架构口径载体（CONTRIBUTING §7） ── */

test('Issue #53 docs/ 架构文档工具面与 TOOL_NAMES 同源（不得残留 41 工具面）', () => {
  const n = String(TOOL_NAMES.size)
  const arch = read('docs/20261114-takeover-architecture.md')
  assert.match(arch, new RegExp(`${n} 工具面`), `架构文档工具面应为 ${n}`)
  assert.doesNotMatch(arch, /41 工具面/, '不得残留旧口径 41 工具面')
  // 流程图标签里的分项必须写成「其中」，否则 ×6+×2+×4 会被读成工具总数 12（合计≠54）
  const label = arch.split('\n').find((l) => l.includes(`${n} 工具面`)) || ''
  assert.match(label, /其中/, '分项（takeover / git 写回 / 只读 PR·QA）必须标明「其中」，避免被读成合计')
})

test('Issue #53 docs/ 架构文档覆盖 scripts/token 落盘与按端点凭据分流', () => {
  const arch = read('docs/20261114-takeover-architecture.md')
  for (const [re, what] of [
    [/\.grape-takeover-scripts/, 'assets.scripts 落盘目录'],
    [/\.grape-takeover-token/, 'GRAPE_SESSION_TOKEN 落盘文件'],
    [/AUTH_SESSION/, 'AUTH_SESSION 身份'],
    [/AUTH_USER/, 'AUTH_USER 身份'],
    [/AUTH_ANY/, 'AUTH_ANY 回退身份'],
    [/接管(会话)?窗口|finish\/abort 即吊销/, 'tko_ 吊销/接管窗口边界'],
  ]) {
    assert.match(arch, re, `架构文档应记录 ${what}`)
  }
})

/* ── QA 第 6 轮（PR #61 head b4d02f6 复审）：README 双语的 401/403 出口必须与实现同口径 ──
 * 实现 src/api.mjs：显式身份下 403 → required_auth（身份/能力边界，不重试），401 → token_expired
 * （tko_ 重开接管/续期，用户级凭据重置 API Key）；两段互斥指引不得合并或退回「同一出口」。 */

test('Issue #53 README 双语：403→required_auth 与 401→token_expired 分列（不得再写同一出口）', () => {
  const markers = [['README.md', 'Per-endpoint credential routing'], ['README.zh.md', '按端点分流凭据']]
  for (const [name, marker] of markers) {
    const line = read(name).split('\n').find((l) => l.includes(marker)) || ''
    assert.ok(line, `${name} 应保留按端点分流凭据的段落`)
    assert.doesNotMatch(line, /401\/403/, `${name} 不得再把 401/403 合成一个出口（实现已拆开两路）`)
    assert.doesNotMatch(line, /同一出口|same exit/i, `${name} 不得再写「401/403 同一出口」`)
    assert.match(line, /403[^\n]*required_auth/, `${name} 应写 403 → required_auth（身份/能力边界）`)
    assert.match(line, /401[^\n]*token_expired/, `${name} 应写 401 → token_expired（凭据本身失效）`)
  }
  // 401 的下一步两段互斥：tko_ 重开接管/续期 ≠ 用户级凭据重置 API Key
  const en = read('README.md').split('\n').find((l) => l.includes('Per-endpoint credential routing')) || ''
  const zh = read('README.zh.md').split('\n').find((l) => l.includes('按端点分流凭据')) || ''
  assert.match(en, /re-?open the takeover|renew/i, '英文版应给 tko_ 的下一步（重开接管/续期）')
  assert.match(en, /API key/i, '英文版应给用户级凭据的下一步（重置 API Key）')
  assert.match(zh, /重开接管|续期/, '中文版应给 tko_ 的下一步（重开接管/续期）')
  assert.match(zh, /API ?Key/i, '中文版应给用户级凭据的下一步（重置 API Key）')
})

/* ── Issue #54：review 决策通道的用户级错误码归一为 403，三种凭据的权限矩阵必须双语同步 ── */
test('Issue #54 README 双语 review 权限矩阵覆盖 tk_/tko_/grape_ × review-pass', () => {
  const cases = [
    ['README.md', 'Review credential matrix (Issue #54)', /tk_.*host|WebUI/i],
    ['README.zh.md', 'Review 凭据权限矩阵（Issue #54）', /tk_ 会话|WebUI/],
  ]
  for (const [name, title, alt] of cases) {
    const sec = sectionOf(read(name), title)
    assert.ok(sec, `${name} 应有「${title}」小节`)
    assert.match(sec, /\`tk_\`/, `${name} 矩阵应列出 tk_ 会话凭据`)
    assert.match(sec, /\`tko_\`/, `${name} 矩阵应列出 tko_ 接管凭据`)
    assert.match(sec, /\`grape_\`/, `${name} 矩阵应列出 grape_ 用户 API Key`)
    assert.match(sec, /review-pass/, `${name} 矩阵应说明 review-pass 权限`)
    assert.match(sec, alt, `${name} 矩阵应给出 takeover/WebUI 替代通道`)
  }
})

test('Issue #54 CHANGELOG 0.5.4 节记录 pipeline 5 节点渲染与 review 405→403', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.5\.4 \(2026-12-21\)$/m)
  assert.ok(at >= 0, 'CHANGELOG.md 必须有 0.5.4 版本节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /#54/, '0.5.4 节应记录 #54')
  assert.match(body, /5 节点|5 个节点|场景节点链/, '0.5.4 节应记录 pipeline 5 节点/场景节点链')
  assert.match(body, /405|E_REVIEW_CHANNEL|review-pass/, '0.5.4 节应记录 review 405→403 归一')
})

/* ── Issue #68（PR #77 第 1 轮复审缺陷 4）：随包 skill 副本是引导面，abort 行必须带用户确认门。
 * 两份副本 + tool-map 属同型残留：agent 照抄 SKILL.md 的「中途放弃」步骤就会直接 abort，
 * 决策门只在工具 description 上补齐不足以堵住引导面。 */

test('Issue #68 随包 skill 副本：takeover_abort 引导行标注需用户确认（两份 SKILL 副本 + tool-map）', () => {
  for (const f of [
    'skills/grape-remote/SKILL.md',
    'integrations/atomcode/plugins/grape-kit/skills/grape-remote/SKILL.md',
  ]) {
    const line = read(f).split('\n').find((l) => l.includes('grape_takeover_abort(')) || ''
    assert.ok(line, `${f} 应保留 takeover_abort 引导行`)
    assert.match(line, /需用户确认/, `${f} 的 abort 引导行必须标注需用户确认（否则引导面绕过决策门）`)
  }
  const map = read('integrations/atomcode/plugins/grape-kit/skills/grape-remote/references/tool-map.md')
  const row = map.split('\n').find((l) => l.startsWith('| grape_takeover_abort')) || ''
  assert.ok(row, 'tool-map 应保留 grape_takeover_abort 行')
  assert.match(row, /需用户确认/, 'tool-map 的 abort 行必须标注需用户确认')
})

/* ── Issue #84：接管前自检的三面口径（MCP 工具 / 安装器 CLI / 文档） ──
 * 新增只读工具 `grape_takeover_doctor` 与 `doctor --takeover`，工具面 54→55；
 * README 双语、CHANGELOG Unreleased 与架构文档必须同 PR 同步（漏改即红）。 */

test('Issue #84 README 双语：点名 grape_takeover_doctor 与 doctor --takeover，工具数与 TOOL_NAMES 同源', () => {
  const n = String(TOOL_NAMES.size)
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.ok(md.includes(`${n} tools`) || md.includes(`${n} 工具`), `${name} 能力总览应为 ${n} 工具（#84，当前注册数）`)
    assert.ok(md.includes('grape_takeover_doctor'), `${name} 应点名 grape_takeover_doctor`)
    assert.ok(md.includes('doctor --takeover'), `${name} 应给出 doctor --takeover 用法`)
    assert.match(md, /接管前自检|pre-takeover self-check/i, `${name} 应说明接管前自检能力`)
  }
})

test('Issue #84 CHANGELOG 0.6.0 记录接管前自检（#84，Added/Fixed 归类）', () => {
  const md = read('CHANGELOG.md')
  // 0.6.0 转正后 Unreleased 载荷已并入 0.6.0 节（版本节不丢 #84 载荷）
  const at = md.search(/^## 0\.6\.0 \(/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.0 转正节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### (Added|Changed|Fixed)/, '0.6.0 节必须按 Added/Changed/Fixed 归类')
  for (const [re, what] of [
    [/grape_takeover_doctor/, '接管前自检只读工具'],
    [/doctor --takeover/, '安装器 doctor --takeover'],
    [/接管前自检/, '接管前自检能力'],
    [/54\s*→\s*55|55 工具/, '工具面 54→55'],
  ]) {
    assert.match(body, re, `0.6.0 节应记录 ${what}`)
  }
})

test('Issue #84 docs/ 架构文档记录 takeover_doctor 与 doctor --takeover', () => {
  const arch = read('docs/20261114-takeover-architecture.md')
  assert.ok(arch.includes('grape_takeover_doctor'), '架构文档应记录 takeover_doctor 工具')
  assert.ok(arch.includes('doctor --takeover'), '架构文档应记录 doctor --takeover 入口')
})

/* ── Issue #84 QA 返修：口径单源（工具数 / 会话凭据四态 / 脚本侧 token / 原因码枚举 / scope 分类） ── */

test('Issue #84 工具面计数单源：src/tools.mjs 文件头与 TOOL_NAMES 实际数量一致', () => {
  const src = read('src/tools.mjs')
  assert.match(src, new RegExp(`${TOOL_NAMES.size} 个工具`), `tools.mjs 头注释应写「${TOOL_NAMES.size} 个工具」（与注册数同源）`)
  assert.doesNotMatch(src, /人工筛选的 54 个工具/, '不得残留旧口径 54')
})

test('Issue #84 会话凭据判据：文档写「未开始接管 → unknown」，脚本侧 token 走 GRAPE_AUTH_FILE', () => {
  for (const name of ['docs/20261114-takeover-architecture.md', 'README.md', 'README.zh.md']) {
    const md = read(name)
    assert.match(md, /unknown/, `${name} 应说明未开始接管判 unknown（不误报 FAIL）`)
  }
  const lib = read('skills/grape-remote/scripts/takeover/_lib.mjs')
  assert.match(lib, /GRAPE_AUTH_FILE/, '随包脚本必须经 GRAPE_AUTH_FILE 解析 token')
  assert.match(lib, /resolveUserToken/, 'finish 侧用户级凭据须走独立解析（不与会话凭据混用）')
})

test('Issue #84 物化原因码枚举级一一对应：内容类失败独立码在 CHANGELOG 与架构文档中登记', () => {
  const md = read('CHANGELOG.md')
  // 0.6.0 转正后 #84 载荷随 0.6.0 节发布（原因码登记不得因转正丢失）
  const at = md.search(/^## 0\.6\.0 \(/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.0 转正节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  const allCodes = [
    'git_missing', 'git_check_ignore_failed', 'path_not_writable', 'token_path_symlink', 'token_path_is_dir',
    'scripts_path_invalid', 'scripts_body_missing', 'scripts_cwd_unrendered', 'scripts_too_large',
    'scripts_dir_conflict', 'unclassified',
  ]
  for (const code of allCodes) {
    assert.ok(body.includes(code), `CHANGELOG 0.6.0 应登记原因码 ${code}`)
  }
  const arch = read('docs/20261114-takeover-architecture.md')
  for (const code of ['scripts_body_missing', 'scripts_cwd_unrendered', 'scripts_too_large']) {
    assert.ok(arch.includes(code), `架构文档应登记原因码 ${code}`)
  }
})

test('Issue #84 required_auth scope 分类单源：tools.mjs 复用 render.requiredScopeOf（不写第二份规则）', () => {
  const renderSrc = read('src/render.mjs')
  assert.match(renderSrc, /export function requiredScopeOf/, 'scope 分类必须由 render.mjs 导出（单源）')
  const toolsSrc = read('src/tools.mjs')
  assert.match(toolsSrc, /R\.requiredScopeOf\(/, 'tools.mjs 必须复用 render 的 scope 分类')
  assert.doesNotMatch(toolsSrc, /可用凭据\/\.test/, 'tools.mjs 不得再写一份 scope 分类规则（优先级会漂移）')
})


/* ── Issue #94：埋点盲区修复 + 0.6.0 转正（track token 文件回落 / voice 发射位 / 安装器事件留位注记） ── */

test('Issue #94 CHANGELOG 0.6.0 转正节覆盖 Unreleased（#78/#80/#82/#83/#84）+ 0.5.5-rc（#85）+ #94 修复', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.6\.0 \(2026-12-25\)$/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.0 (2026-12-25) 转正节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /### (Added|Changed|Fixed)/, '0.6.0 节必须按 Added/Changed/Fixed 归类')
  for (const issue of ['#78', '#80', '#82', '#83', '#84', '#85', '#94']) {
    assert.ok(body.includes(issue), `0.6.0 节应并入 ${issue} 载荷/修复`)
  }
  for (const [re, what] of [
    [/0\.5\.5-rc/, '0.5.5-rc 候选转正衔接'],
    [/track token/, '#94 track token 文件凭据回落'],
    [/config\.json|GRAPE_AUTH_FILE/, '#94 文件凭据通道同源'],
    [/kit\.voice\.submit/, '#94 voice 发射位'],
    [/安装器事件留位注记/, '#94 安装器事件裁量项如实留位注记'],
    [/0\.5\.5-rc → 0\.6\.0|0\.5\.5-rc→0\.6\.0/, '#94 版本转正'],
  ]) {
    assert.match(body, re, `0.6.0 节应记录 ${what}`)
  }
  const at055rc = md.search(/^## 0\.5\.5-rc \(2026-12-22\)$/m)
  assert.ok(at055rc > at, '0.5.5-rc 候选节应保留在 0.6.0 之后')
  // CHANGELOG 基数自检：历史版本节 33 节逐节保留 + 0.6.0 转正 1 节 = 34 节（条目数守恒）
  const versionSections = md.match(/^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(/gm) || []
  assert.equal(versionSections.length, 37, '版本节数量应守恒：历史 33 节 + 0.6.0 转正 1 节 + 0.6.1-next.0 候选 1 节 + 0.6.1-next.1 候选 1 节 + 0.6.1-next.2 候选 1 节 = 37')
})

test('Issue #94 README 双语 0.6.0 版本表与遥测披露同步（D2=a 代价句 + D8=a 开关族 + D9=b repo 信封）', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.version, '0.6.1-next.2', 'package.json 应为 0.6.1-next.2 候选版（0.6.0 已转正，候选先行）')
  for (const [name, md] of [['README.md', read('README.md')], ['README.zh.md', read('README.zh.md')]]) {
    assert.match(md, /\| 0\.6\.0 \| 2026-12-25 \|/, `${name} 版本表应新增 0.6.0 行`)
    assert.match(md, /34 条发布记录/, `${name} 发布记录计数应随 0.6.1-next.2 候选更新为 34`)
    assert.match(md, /D2=a/, `${name} 遥测披露应标明 D2=a 代价句`)
    assert.match(md, /D8=a/, `${name} 遥测披露应标明 D8=a 开关族`)
    assert.match(md, /D9=b/, `${name} 遥测披露应标明 D9=b repo 信封披露`)
    assert.match(md, /config\.json/, `${name} 披露节应说明文件凭据回落`)
    assert.match(md, /GRAPE_AUTH_FILE/, `${name} 披露节应说明 GRAPE_AUTH_FILE 文件通道`)
    const telemAt = md.search(/^## (?:Usage statistics \(telemetry\)|使用统计（遥测）)/m)
    assert.ok(telemAt >= 0, `${name} 应保留遥测披露节`)
    const telem = md.slice(telemAt)
    assert.match(telem, /grape_voice_capture/, `${name} 披露节应说明 voice 走 grape_voice_capture`)
    assert.match(telem, /\/api\/feedback/, `${name} 披露节应说明 voice 提交到 /api/feedback`)
    assert.doesNotMatch(telem, /kit\.voice\.submit/, `${name} 披露节不得再宣称 voice 遥测发射位`)
    assert.match(md, new RegExp(name === 'README.md' ? 'installer' : '安装器', 'i'), `${name} 披露节应说明安装器事件留位`)
    assert.match(md, name === 'README.md' ? /not emit telemetry|do NOT emit telemetry|does not emit telemetry/i : /不发射/, `${name} 披露节应写明安装器本版不发射事件`)
    assert.match(md, /GRAPE_TELEMETRY=0/, `${name} 披露节应列出开关族`)
    assert.match(md, /GRAPE_KIT_SKIP_TELEMETRY=1/, `${name} 披露节应列出 alias 开关`)
    assert.match(md, /GRAPE_KIT_NO_TELEMETRY=1/, `${name} 披露节应列出 alias 开关`)
    assert.match(md, /repo_ref/, `${name} 披露节应载明 repo_ref 事件级信封字段`)
  }
})

/* ── Issue #96：list_runtime_credentials 非空渲染回归（用户可见输出变化 → CHANGELOG Unreleased + §7 触发判据） ── */

test('Issue #96 CHANGELOG 0.6.1-next.0 候选节 ### Fixed 登记 list_runtime_credentials 表格渲染修复', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## Unreleased$/m)
  assert.ok(at >= 0, 'CHANGELOG.md 必须保留 ## Unreleased 段（CONTRIBUTING §7）')
  // 0.6.1-next.0 候选簿记把 Unreleased 载荷并入候选节（版本节不丢 #96 载荷）
  const sec = md.search(/^## 0\.6\.1-next\.0 \(2026-12-25\)$/m)
  assert.ok(sec >= 0 && sec > at, '0.6.1-next.0 候选节应位于 Unreleased 之后')
  const next = md.slice(sec + 1).search(/^## /m)
  const body = next === -1 ? md.slice(sec) : md.slice(sec, sec + 1 + next)
  assert.match(body, /### Fixed/, '修复类改动应在候选节归入 ### Fixed')
  assert.match(body, /grape_list_runtime_credentials/, '候选节条目应点名 grape_list_runtime_credentials')
  assert.match(body, /#96/, '候选节条目应带 #96 编号')
  assert.match(body, /\{h,\s*v\}/, '候选节条目应记录列定义改 {h,v} 取值函数')
  assert.match(body, /R18b/, '候选节条目应记录非空渲染回归 R18b')
})

test('Issue #96 CONTRIBUTING §7 CHANGELOG 触发判据覆盖用户可见输出差异', () => {
  const md = read('CONTRIBUTING.md')
  const at = md.search(/^## 7\. 文档同步要求$/m)
  assert.ok(at >= 0, 'CONTRIBUTING 应保留 §7 文档同步要求')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(body, /用户可见输出/, '§7 的 CHANGELOG 判据应写明「用户可见输出变化」（渲染/返回内容差异同样触发）')
})

/* ── Issue #101：遥测/API 统一 app/版本/条件契约头与信封 app.channel='mcp'，双语 README 传输契约必须同步 ── */

test('Issue #101 README 双语遥测传输契约：统一 app/版本/条件契约头 + 信封 app.channel=mcp', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    const telemAt = md.search(/^## (?:Usage statistics \(telemetry\)|使用统计（遥测）)/m)
    assert.ok(telemAt >= 0, `${name} 应保留遥测披露节`)
    const telem = md.slice(telemAt)
    assert.match(telem, /x-grape-app-version/, `${name} 传输小节应写明版本头 x-grape-app-version`)
    assert.match(telem, /X-Grape-Contract-Version/, `${name} 传输小节应写明条件契约头 X-Grape-Contract-Version`)
    assert.match(telem, /GRAPE_CONTRACT_VERSION/, `${name} 应写明契约版本来源含 GRAPE_CONTRACT_VERSION`)
    assert.match(telem, /probeServer/, `${name} 应写明契约版本来源含 probeServer 实测`)
    assert.match(telem, /openapi-\*\.json/, `${name} 应写明契约版本来源含 ~/.grape/openapi-*.json 缓存`)
    assert.match(telem, /trim/i, `${name} 应写明契约版本值 trim`)
    assert.match(telem, /64/, `${name} 应写明契约版本 ≤64 截断`)
    assert.match(telem, /opts\.headers/, `${name} 应写明 opts.headers 可覆盖默认头`)
    assert.match(telem, /app\.channel/, `${name} 应写明遥测信封 app.channel`)
    assert.match(telem, /app\.channel[^\n]*mcp|mcp[^\n]*app\.channel|app: \{[^}]*channel: 'mcp'/, `${name} 应写明信封 app.channel='mcp'`)
  }
  // #101 随 0.6.1-next.2 首次发布：发布节内不得残留「不发布 / 不合入」旧口径，与节首导语/双语 README 账实一致
  const changelog = read('CHANGELOG.md')
  const at = changelog.search(/^## 0\.6\.1-next\.2 \(2026-12-31\)$/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.1-next.2 候选节')
  const next = changelog.slice(at + 1).search(/^## /m)
  const body = next === -1 ? changelog.slice(at) : changelog.slice(at, at + 1 + next)
  assert.doesNotMatch(body, /不发布|不合入/, '0.6.1-next.2 发布节内不得残留「不发布 / 不合入」旧口径')
  assert.doesNotMatch(body, /代码准备不发布/, '0.6.1-next.2 发布节内 #101 标题不得再写「代码准备不发布」')
  assert.match(body, /#101[^\n]*首次随本候选版发布|#101[^\n]*首次发布/, '0.6.1-next.2 发布节内 #101 条目须明示随本候选版首次发布')
})

/* ── Issue #108：kit.voice.capture / feedback 上下文 / mine·retract / tool.invoke 语义字段 ── */

test('Issue #108 CHANGELOG Unreleased 与双语 README / skill 同步（不 bump 版本）', () => {
  const md = read('CHANGELOG.md')
  const at = md.search(/^## Unreleased$/m)
  assert.ok(at >= 0, 'CHANGELOG.md 必须保留 ## Unreleased 段')
  const firstVersion = md.search(/^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(/m)
  const body = md.slice(at, firstVersion)
  for (const re of [
    /### (Added|Changed)/,
    /#108/,
    /kit\.voice\.capture/,
    /grape_voice_mine/,
    /grape_voice_retract/,
    /client_channel/,
    /plugin_version/,
    /client_os/,
    /category/,
    /write/,
    /handoff/,
    /65\s*→\s*67|67 工具/,
  ]) {
    assert.match(body, re, `CHANGELOG Unreleased 应记录 #108（${re}）`)
  }
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.version, '0.6.1-next.2', '版本由 dev 基线 #109 推进为 0.6.1-next.2；本单只记录 Unreleased，不额外 bump')
  for (const [name, re] of [
    ['README.md', /kit\.voice\.capture/],
    ['README.zh.md', /kit\.voice\.capture/],
  ]) {
    const text = read(name)
    const telemAt = text.search(/^## (?:Usage statistics \(telemetry\)|使用统计（遥测）)/m)
    assert.ok(telemAt >= 0, `${name} 应保留遥测披露节`)
    const telem = text.slice(telemAt)
    assert.match(telem, re, `${name} 披露节应说明 kit.voice.capture`)
    assert.match(telem, /client_channel/, `${name} 披露节应说明 client_channel`)
    assert.match(telem, /preview/i, `${name} 披露节应说明 preview 路径`)
  }
  for (const rel of [
    'skills/grape-remote/SKILL.md',
    'integrations/atomcode/plugins/grape-kit/skills/grape-remote/SKILL.md',
    'integrations/atomcode/plugins/grape-kit/skills/grape-remote/references/tool-map.md',
  ]) {
    const skill = read(rel)
    assert.match(skill, /grape_voice_mine/, `${rel} 应同步 grape_voice_mine`)
    assert.match(skill, /grape_voice_retract/, `${rel} 应同步 grape_voice_retract`)
  }
})

/* ── Issue #103：Grape 会话工具组（6 工具，59→65）文档/引导面同步 ── */

test('Issue #103 README 双语 / 引导面 / CHANGELOG 同步 Grape 会话 6 工具与确认门', () => {
  const chatTools = [
    'grape_list_chat_conversations', 'grape_ensure_issue_chat', 'grape_get_chat_messages',
    'grape_send_chat_message', 'grape_wait_chat_reply', 'grape_recall_chat_message',
  ]
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    const n = String(TOOL_NAMES.size)
    assert.ok(md.includes(`${n} tools`) || md.includes(`${n} 工具`), `${name} 能力总览应为 ${n} 工具`)
    for (const tool of chatTools) assert.ok(md.includes(tool), `${name} 应点名 ${tool}`)
    assert.match(md, /Grape 会话|Grape chat|会话工具/, `${name} 应说明 Grape 会话能力`)
    const chatLine = md.split('\n').find((l) => l.includes('grape_get_chat_messages')) || ''
    assert.match(chatLine, /3000/, `${name} Grape 会话条目应写明长正文 3000 字截断上限`)
    assert.match(chatLine, /\b50\b/, `${name} Grape 会话条目应写明默认约 50 条`)
  }
  for (const f of [
    'skills/grape-remote/SKILL.md',
    'integrations/atomcode/plugins/grape-kit/skills/grape-remote/SKILL.md',
  ]) {
    const md = read(f)
    assert.match(md, /Grape 会话/, `${f} 应新增 Grape 会话无 GUI 交互流`)
    for (const tool of chatTools) assert.ok(md.includes(tool), `${f} 应点名 ${tool}`)
    assert.match(md, /20/, `${f} 应披露会话列表最近 20 条`)
    assert.match(md, /grape_ensure_issue_chat[^\n]*确认/, `${f} 交互流第 2 步应标 ensure 确认门`)
  }
  const map = read('integrations/atomcode/plugins/grape-kit/skills/grape-remote/references/tool-map.md')
  assert.match(map, new RegExp(`${TOOL_NAMES.size} 工具`), `tool-map 工具面应为 ${TOOL_NAMES.size}`)
  for (const tool of chatTools) assert.ok(map.includes(tool), `tool-map 应列 ${tool}`)
  assert.match(map, /grape_send_chat_message[^\n]*需用户确认/, 'tool-map 的发送行必须标注需用户确认')
  assert.match(map, /grape_recall_chat_message[^\n]*需用户确认/, 'tool-map 的撤回行必须标注需用户确认')

  const changelog = read('CHANGELOG.md')
  const at = changelog.search(/^## 0\.6\.1-next\.2 \(2026-12-31\)$/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.1-next.2 候选节')
  const next = changelog.slice(at + 1).search(/^## /m)
  const body = next === -1 ? changelog.slice(at) : changelog.slice(at, at + 1 + next)
  assert.match(body, /### Added/)
  assert.match(body, /#103/)
  assert.match(body, /grape_list_chat_conversations/)
  assert.match(body, /59\s*→\s*65|59→65|65 工具/)
  assert.match(body, /error receipt|error_code/)
  assert.match(body, /3000/, 'CHANGELOG #103 应同步长正文 3000 字截断上限')
  assert.match(body, /\b50\b/, 'CHANGELOG #103 应同步默认约 50 条')
})

test('#104 README 双语 / SKILL / mcp.json / CHANGELOG 0.6.1-next.2 发布节同步默认地址与归一化', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.match(md, /export GRAPE_BASE_URL=https:\/\/www\.grapedev\.cn\//, `${name} 环境变量示例默认地址应带尾斜杠`)
    assert.match(md, /auth init --token grape_xxx --base-url https:\/\/www\.grapedev\.cn\//, `${name} auth init 示例应带尾斜杠`)
    assert.match(md, /GRAPE_BASE_URL[\s\S]{0,160}(?:默认|default)[\s\S]{0,40}https:\/\/www\.grapedev\.cn\//i, `${name} 应写明 base_url 优先级链与带尾斜杠默认值`)
    assert.match(md, /normalize|归一化|trim/i, `${name} 应说明地址归一化口径`)
  }
  const skill = read('skills/grape-remote/SKILL.md')
  assert.match(skill, /默认 `https:\/\/www\.grapedev\.cn\/`/, 'SKILL 默认地址应带尾斜杠')
  assert.match(skill, /localhost:8000/, 'SKILL 应保留旧默认陷阱提示（已注入默认，不再回落）')
  assert.match(skill, /export GRAPE_BASE_URL=https:\/\/www\.grapedev\.cn\//, 'SKILL 命令模板默认地址应带尾斜杠')
  const mcp = JSON.parse(read('integrations/atomcode/plugins/grape-kit/mcp.json'))
  assert.equal(mcp.mcpServers['grape-kit'].env.GRAPE_BASE_URL, DEFAULT_BASE_URL, 'atomcode 插件默认 env 与 DEFAULT_BASE_URL 一致')
  const ref = read('integrations/atomcode/plugins/grape-kit/skills/grape-remote/references/install-and-auth.md')
  assert.match(ref, /"GRAPE_BASE_URL": "https:\/\/www\.grapedev\.cn\/"/, 'atomcode 安装参考默认地址一致')

  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.6\.1-next\.2 \(2026-12-31\)$/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.1-next.2 候选节')
  const next = md.slice(at + 1).search(/^## /m)
  const unreleased = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  assert.match(unreleased, /#104/, 'CHANGELOG 0.6.1-next.2 节应登记 #104')
  assert.match(unreleased, /DEFAULT_BASE_URL|normalizeBaseUrl/, 'CHANGELOG 应披露单源常量/归一化')
  assert.match(unreleased, /https:\/\/www\.grapedev\.cn\//, 'CHANGELOG 应写明带尾斜杠默认地址')
  assert.match(unreleased, /test\/api\.test\.mjs|test\/setup\.test\.mjs|test\/cli\.test\.mjs/, 'CHANGELOG 应锚定新增/更新测试')
})

/* ── Issue #105：token 展示统一 *******（单源掩码 + 递归脱敏器 + auth init 占位） ── */

test('#105 README 双语 / SKILL / CHANGELOG 0.6.1-next.2 发布节记录固定 ******* 展示口径与 auth init 占位说明', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.ok(md.includes('*******'), `${name} 应写固定掩码 *******`)
    assert.match(md, /maskSecret/, `${name} 应披露单源 maskSecret`)
    assert.match(md, /placeholder|占位/, `${name} 应说明用刚输入的 Key 替换占位符`)
    assert.match(md, /setx GRAPE_API_TOKEN "/, `${name} 的 Windows setx 模板应为空格分隔语法（setx VAR "value"）`)
    assert.doesNotMatch(md, /setx GRAPE_API_TOKEN=/, `${name} 不得把 POSIX export 的 = 误套到 setx`)
    assert.match(md, /工具名|tool names?/i, `${name} 应说明脱敏不误伤 grape_* 工具名`)
    assert.match(md, /token_expires_at/, `${name} 应说明非敏感字段（token_expires_at 等）保留`)
  }
  for (const skillPath of ['skills/grape-remote/SKILL.md', 'integrations/atomcode/plugins/grape-kit/skills/grape-remote/SKILL.md']) {
    const skill = read(skillPath)
    assert.ok(skill.includes('*******'), `${skillPath} 应披露固定 ******* 展示口径`)
    assert.match(skill, /maskSecret|脱敏/, `${skillPath} 应说明展示脱敏口径`)
  }
  const md = read('CHANGELOG.md')
  const at = md.search(/^## 0\.6\.1-next\.2 \(2026-12-31\)$/m)
  assert.ok(at >= 0, 'CHANGELOG 应有 0.6.1-next.2 候选节')
  const next = md.slice(at + 1).search(/^## /m)
  const body = next === -1 ? md.slice(at) : md.slice(at, at + 1 + next)
  for (const [re, what] of [
    [/#105/, '#105 条目'],
    [/\*{7}/, '固定 ******* 掩码'],
    [/maskSecret/, 'maskSecret 单源'],
    [/fallbackJson|兜底/, '兜底递归脱敏'],
    [/auth init/, 'auth init 占位'],
    [/setx GRAPE_API_TOKEN "/, 'setx 空格分隔语法'],
    [/工具名|tool names?/i, '脱敏不误伤工具名'],
    [/token_expires_at/, '非敏感字段豁免'],
    [/apiUpload|常规渲染/, '常规展示出口统一脱敏'],
    [/secret-display\.test\.mjs|setup\.test\.mjs/, '测试锚定'],
  ]) {
    assert.match(body, re, `CHANGELOG 0.6.1-next.2 发布节应记录 ${what}`)
  }
  assert.doesNotMatch(body, /setx GRAPE_API_TOKEN=/, 'CHANGELOG 不得保留 setx = 写法')
})

/* ── Issue #107：issue 正文/事件时间线取消静默截断，双语 README + CHANGELOG 0.6.1-next.2 发布节同步 ── */

test('Issue #107 CHANGELOG 0.6.1-next.2 发布节登记静默截断修复 + README 双语披露输出上限与全文出口', () => {
  const cl = read('CHANGELOG.md')
  const at = cl.search(/^## 0\.6\.1-next\.2 \(2026-12-31\)$/m)
  assert.ok(at >= 0, 'CHANGELOG.md 应有 0.6.1-next.2 候选节')
  const next = cl.slice(at + 1).search(/^## /m)
  const body = next === -1 ? cl.slice(at) : cl.slice(at, at + 1 + next)
  assert.match(body, /#107/, '0.6.1-next.2 发布节须登记 #107')
  assert.match(body, /20000/, '0.6.1-next.2 发布节须写明 20000 字上限')
  assert.match(body, /grape_get_issue_events|事件时间线/, '0.6.1-next.2 发布节须覆盖事件时间线截断')
  for (const name of ['README.md', 'README.zh.md']) {
    const md = read(name)
    assert.match(md, /20000/, `${name} 须披露 issue 正文 20000 字上限`)
    assert.match(md, /grape_get_issue_events/, `${name} 须披露事件时间线工具`)
    assert.match(md, name === 'README.md' ? /20 events|latest 20|most recent 20/i : /最近 20 条/, `${name} 须披露事件时间线只显示最近 20 条`)
    assert.match(md, /grape issues events/, `${name} 须披露全量事件出口命令`)
    assert.match(md, /grape-kit-issue-|全文|落盘/, `${name} 须披露正文全文出口`)
  }

})
