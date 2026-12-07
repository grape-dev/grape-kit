import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { findTool } from '../src/tools.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (f) => readFileSync(`${ROOT}/${f}`, 'utf8')

/* 按二级标题切出小节：断言锚定新增小节本身，避免被正文其它段落「顺带满足」。 */
const section = (md, heading) => {
  const start = md.indexOf(`## ${heading}`)
  assert.notEqual(start, -1, `SKILL.md 应有「## ${heading}」小节`)
  const rest = md.slice(start + 2)
  const end = rest.search(/\n## /)
  return end === -1 ? rest : rest.slice(0, end)
}

/* ── Issue #57：grape-remote skill 补齐 CLI 通道 / confirm done 归因 / vod 终态 / 前置检查 / 长节点耗时 ──
 * Seam = 公开交付面：SKILL.md 正文 + grape_confirm_done 工具 description（模型直读的知识）。
 * 不改运行时逻辑。 */

test('#57 skill 新增「CLI 通道」小节：token 注入、base_url 默认陷阱、issue_id 语义 + 命令模板', () => {
  const cli = section(read('skills/grape-remote/SKILL.md'), 'CLI 通道')
  assert.match(cli, /mcpServers[\s\S]{0,80}env|宿主 MCP env/i, '应说明宿主 MCP env 注入落点')
  assert.match(cli, /localhost:8000/, '应写明 CLI 默认 base_url 是 localhost:8000 的陷阱')
  assert.match(cli, /GRAPE_BASE_URL/, '应给出 GRAPE_BASE_URL 覆盖')
  assert.match(cli, /--issue_id/, '应给出 --issue_id 入参模板')
  assert.match(cli, /issue number|issue_number|issue 编号[\s\S]{0,40}issue_id|issue_id[\s\S]{0,60}(不是|而非)[\s\S]{0,20}(number|编号)/, '应说明 --issue_id 取服务端 issue_id 而非 number')
  assert.match(cli, /grape issues detail[\s\S]{0,120}--json-out/, '命令模板应含 detail --json-out 读 issue_id')
  assert.match(cli, /grape issues confirm done --issue_id/, '命令模板应含 confirm done --issue_id')
  assert.match(cli, /confirm done --issue_id[\s\S]{0,200}--json[\s\S]{0,120}confirmation/, '命令模板应带必填 body `--json {"confirmation":...}`（契约 requestBody.required=true）')
})

test('#57 confirm_done 失败归因顺序：先查 number/issue_id 语义，再判 401/403', () => {
  const cli = section(read('skills/grape-remote/SKILL.md'), 'CLI 通道')
  assert.match(cli, /失败归因|归因顺序/, 'skill 应单列 confirm done 失败归因')
  assert.match(cli, /(先|优先)[\s\S]{0,60}(number|issue_id)[\s\S]{0,120}(401|403)|401\/403[\s\S]{0,60}(number|issue_id)/, '应写明先查参数语义再看权限')
  assert.match(cli, /未找到 #?N|未找到\s*#?N|exit=1/, '应给出参数错误的可观察信号（如 未找到 / exit=1）')
})

test('#57 confirm-done 通道归因与契约一致：user_only 端点、会话级 tk_ → 403、给下一步', () => {
  const cli = section(read('skills/grape-remote/SKILL.md'), 'CLI 通道')
  // 契约 ~/.grape/openapi-2.3.1a1.json：POST /api/issues/{issue_id}/confirm-done 的 x-token-scope=user_only
  assert.match(cli, /confirm-done[\s\S]{0,160}user_only|user_only[\s\S]{0,160}confirm-done/, '应写明 confirm-done 端点 x-token-scope=user_only')
  assert.match(cli, /tk_[\s\S]{0,60}403|403[\s\S]{0,60}tk_/, '应写明会话级 tk_ 调 confirm-done 会 403')
  assert.match(cli, /GRAPE_CLI_MODE=USER|GRAPE_API_TOKEN/, '403 应给出换用户级凭据通道的下一步')
  assert.doesNotMatch(cli, /换 ?token 无效/, '不得保留「换 token 无效」这类绝对结论')
  // 可见性只由 GRAPE_CLI_MODE 决定：WORKER 模式下即使有 GRAPE_API_TOKEN 也隐藏
  assert.match(cli, /GRAPE_CLI_MODE=USER\|ALL/, '可见性应由 GRAPE_CLI_MODE 决定')
  assert.doesNotMatch(cli, /或已提供[^。\n]{0,20}GRAPE_API_TOKEN[^。\n]{0,10}才可见/, '不得声称「已提供 GRAPE_API_TOKEN 才可见」')
})

test('#57 平台知识速查补 vod 单节点 completed 合法性：正常终态、非停滞、无需重跑', () => {
  const skill = read('skills/grape-remote/SKILL.md')
  assert.match(skill, /vod[\s\S]{0,240}completed/, '速查应说明 vod 单节点 completed')
  assert.match(skill, /正常终态/, '应标注正常终态')
  assert.match(skill, /非停滞|不是停滞/, '应显式说明不是停滞')
  assert.match(skill, /无需重跑|不用重跑/, '应说明无需重跑')
})

test('#57 触发前：running 前置检查 + 空 dev_scene 的 sre 缺失/智能推荐预警', () => {
  const skill = read('skills/grape-remote/SKILL.md')
  assert.match(skill, /grape_get_pipeline_info/, '触发前应先查 pipeline')
  assert.match(skill, /已有[\s\S]{0,40}running[\s\S]{0,40}(不|勿|不要)[\s\S]{0,20}(重复)?触发|running[\s\S]{0,60}不[\s\S]{0,10}(重复)?触发/, '应说明已有 running 节点不重复触发')
  assert.match(skill, /dev_scene/, '应提到目标仓库 dev_scene')
  assert.match(skill, /sre[\s\S]{0,60}(缺失|不含|无法自动部署)|智能推荐/, '空 dev_scene 应预警 sre 缺失/智能推荐')
})

test('#57 等待/复查补 coding 等长节点耗时预期：>300s 超时后用 get_task_status 复查', () => {
  const pacing = section(read('skills/grape-remote/SKILL.md'), '等待与复查节奏')
  assert.match(pacing, /coding[\s\S]{0,120}300s|[>＞]\s*300s/, '应说明 coding 等长节点 >300s')
  assert.match(pacing, /grape_get_task_status/, '超时后应改用 get_task_status 复查')
  assert.match(pacing, /grape_wait_task/, '应说明 wait_task 是默认等待入口')
  const numbered = pacing.match(/^\d\. \*\*/gm) ?? []
  assert.equal(numbered.length, 4, '编号清单应为四条')
  assert.match(pacing, /这四条/, '导语应与四条编号一致（不得写「这三条」）')
})

test('#57 grape_confirm_done 描述同步 number→issue_id 解析与失败判据', () => {
  const done = findTool('grape_confirm_done')
  assert.match(done.description, /issue_id/, '描述应写明内部 issue_id')
  assert.match(done.description, /number/, '描述应写明 number 入参')
  assert.match(done.description, /confirm-done/, '描述应写明端点语义')
  assert.match(done.description, /(先|优先)[\s\S]{0,80}(number|issue_id)[\s\S]{0,160}(401|403)|401[\s\S]{0,80}403/, '失败应先查参数语义再判 401/403')
  assert.match(done.description, /必须先向用户确认|用户决策层/, '决策门应保留')
  assert.match(done.description, /user_only/, '通道描述应与契约一致：confirm-done 为 user_only')
  assert.match(done.description, /GRAPE_CLI_MODE=USER|用户级\s*`?grape_/, '403 分支应给出下一步（换用户级凭据通道）')
  assert.doesNotMatch(done.description, /换 ?token 无效/, '不得保留「换 token 无效」这类绝对结论')
})