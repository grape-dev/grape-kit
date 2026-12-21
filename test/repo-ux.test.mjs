/**
 * Issue #83 净新增范围：sync/list 仓库列表的截断标记、缺失字段标注、角色归一化。
 *
 * seam（公开接口）：MCP 工具 schema（入参）+ native 返回结构 + render 文本（用户可见）。
 * 只锁行为，不测内部实现：
 * - sync_repos 支持 repo 过滤 / page+page_size 分页 / 截断标记（不再静默 8KB JSON 截断）
 * - managed 列表缺场景/分支时显式「（接口未返回）」，角色在 managed/member 两视图归一
 * - 空列表给下一步，不返回 bare「（空）」
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { api } from '../src/api.mjs'
import { findTool } from '../src/tools.mjs'
import * as R from '../src/render.mjs'

const repoRows = () => {
  const rows = Array.from({ length: 56 }, (_, i) => ({
    repo_key: `gitcode:acme/repo-${i}`,
    can_host: `repo-${i}`,
    provider: 'gitcode',
  }))
  rows.push({ repo_key: 'gitcode:acme/can-host', can_host: 'can-host', provider: 'gitcode' })
  return rows
}

function stubApi(over = {}) {
  const calls = []
  const base = {
    syncRepos: async (q) => {
      calls.push(['syncRepos', q])
      return { synced: 57, repos: repoRows() }
    },
    managedRepos: async () => [],
    memberRepos: async () => [],
  }
  const merged = { ...base, ...over }
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined) delete api[k]
    else api[k] = v
  }
  return calls
}

/* ── sync_repos ───────────────────────────────────────────────────────── */

test('sync_repos：schema 暴露 repo 过滤与分页参数', () => {
  const props = findTool('grape_sync_repos').schema.properties
  for (const k of ['repo', 'page', 'page_size']) assert.ok(k in props, `sync_repos 应有 ${k} 入参`)
})

test('sync_repos：56+ 仓库可按 repo= 一次定位 can_host 目标（过滤后不截断）', async () => {
  stubApi()
  const out = await findTool('grape_sync_repos').native({ repo: 'can-host' })

  assert.equal(out.filter, 'can-host')
  assert.equal(out.total, 1, '过滤后总量应为 1')
  assert.equal(out.returned, 1)
  assert.equal(out.truncated, false)
  assert.equal(out.repos[0].repo_key, 'gitcode:acme/can-host')

  const text = findTool('grape_sync_repos').render(out)
  assert.match(text, /can-host/, '目标仓库必须出现在输出里')
  assert.match(text, /can_host/, '输出应带 can_host 列，避免二次探测')
})

test('sync_repos：分页时超出本页的条目带截断标记并给出 repo=/page= 下一步', async () => {
  stubApi()
  const out = await findTool('grape_sync_repos').native({ page: 2, page_size: 10 })

  assert.equal(out.total, 57)
  assert.equal(out.returned, 10)
  assert.equal(out.truncated, true)
  assert.equal(out.has_more, true)
  assert.equal(out.repos[0].repo_key, 'gitcode:acme/repo-10', '第 2 页从第 11 条开始')

  const text = findTool('grape_sync_repos').render(out)
  assert.match(text, /已截断/)
  assert.match(text, /repo=/)
  assert.match(text, /page=3|下一页/, '截断提示应给出取后续页的可执行动作')
})

test('sync_repos：末页 truncated/has_more 为 false，不再提示不存在的下一页', async () => {
  stubApi()
  const out = await findTool('grape_sync_repos').native({ page: 6, page_size: 10 })

  assert.equal(out.total, 57)
  assert.equal(out.returned, 7)
  assert.equal(out.has_more, false)
  assert.equal(out.truncated, false, '末页没有后续条目，不得恒标 truncated')

  const text = findTool('grape_sync_repos').render(out)
  assert.doesNotMatch(text, /page=7/, '末页不得提示不存在的 page=7')
  assert.doesNotMatch(text, /已截断/, '末页不再标已截断')
  assert.match(text, /最后一页|末页/, '末页应明确告知已到末页')
})

test('sync_repos：越界页（total>0、本页 0 条）明说本页无条目并指回 page=1', async () => {
  stubApi()
  const out = await findTool('grape_sync_repos').native({ page: 9, page_size: 10 })

  assert.equal(out.total, 57)
  assert.equal(out.returned, 0)
  assert.equal(out.has_more, false)
  assert.equal(out.truncated, false)

  const text = findTool('grape_sync_repos').render(out)
  assert.doesNotMatch(text, /同步结果为空/, 'total>0 时不得误报同步结果为空')
  assert.match(text, /本页无条目/, '越界页应明说本页无条目')
  assert.match(text, /共 57 个/, '应告知实际总量')
  assert.match(text, /page=1/, '应给出回到第 1 页的下一步')
})

test('sync_repos：过滤后越界页明说本页无条目，不误报「过滤后 0 个命中」', async () => {
  stubApi()
  const out = await findTool('grape_sync_repos').native({ repo: 'can-host', page: 2, page_size: 10 })

  assert.equal(out.total, 1)
  assert.equal(out.returned, 0)

  const text = findTool('grape_sync_repos').render(out)
  assert.doesNotMatch(text, /过滤后 0 个命中/, '命中 1 条但越界时不得误报 0 命中')
  assert.match(text, /本页无条目/)
  assert.match(text, /共 1 个/)
  assert.match(text, /page=1/)
})

test('sync_repos：服务端只回同步数量、无仓库明细时明说并给替代查看入口', async () => {
  stubApi({ syncRepos: async () => ({ synced: 56 }) })
  const out = await findTool('grape_sync_repos').native({})

  const text = findTool('grape_sync_repos').render(out)
  assert.match(text, /同步数量|未返回仓库明细/)
  assert.match(text, /grape_list_managed_repos|grape_list_repos_member/, '缺明细时给可执行的查看入口')
})

/* ── list_managed_repos / list_repos_member ───────────────────────────── */

test('managed 列表：场景/分支缺失显式标注「（接口未返回）」，不显示空白', () => {
  const text = findTool('grape_list_managed_repos').render([
    { repo_key: 'acme/a', scene_id: '', work_branch: null, role: 'member' },
    { repo_key: 'acme/b', scene_id: 'custom-x', work_branch: 'dev', role: 'project_admin' },
  ])
  assert.match(text, /（接口未返回）/, '缺失列必须有显式占位')
  assert.match(text, /custom-x/, '有值的场景照常显示')
  assert.match(text, /dev/, '有值的分支照常显示')
})

test('managed 列表：角色归一化为 Member / Maintainer / Admin', () => {
  const text = findTool('grape_list_managed_repos').render([
    { repo_key: 'acme/a', scene_id: 'custom-a', work_branch: 'dev', role: 'member' },
    { repo_key: 'acme/b', scene_id: 'custom-b', work_branch: 'dev', role: 'project_admin' },
  ])
  assert.match(text, /\| Member \|/)
  assert.match(text, /\| Admin \|/)
})

test('member 列表：角色口径与 managed 一致（大小写/下划线变体归一）', () => {
  const text = findTool('grape_list_repos_member').render([
    { repo_key: 'acme/a', role: 'maintainer' },
    { repo_key: 'acme/b', role: 'MEMBER' },
    { repo_key: 'acme/c', role: '' },
  ])
  assert.match(text, /\| Maintainer \|/)
  assert.match(text, /\| Member \|/)
  assert.match(text, /（接口未返回）/, '角色缺失同样显式标注')
})

test('角色归一化映射：已知角色大小写/下划线变体收敛为同一显示值', () => {
  assert.equal(R.normalizeRole('member'), 'Member')
  assert.equal(R.normalizeRole('MEMBER'), 'Member')
  assert.equal(R.normalizeRole('maintainer'), 'Maintainer')
  assert.equal(R.normalizeRole('Maintainer'), 'Maintainer')
  assert.equal(R.normalizeRole('admin'), 'Admin')
  assert.equal(R.normalizeRole('project_admin'), 'Admin')
  assert.equal(R.normalizeRole(''), '')
  assert.equal(R.normalizeRole(undefined), '')
})

test('managed/member 空列表给下一步而不是裸「（空）」', () => {
  stubApi()
  const managed = findTool('grape_list_managed_repos').render([])
  const member = findTool('grape_list_repos_member').render([])
  assert.match(managed, /grape_list_repos_member|grape_sync_repos/)
  assert.match(member, /grape_list_managed_repos|grape_sync_repos/)
})

/* ── dashboard 角色归一（两视图一致） ─────────────────────────────────── */

test('dashboard 成员角色使用同一归一化口径', () => {
  const text = R.renderRepoDashboard({
    repo: 'acme/a',
    members: [
      { username: 'alice', role: 'maintainer' },
      { username: 'bob', role: 'project_admin' },
    ],
  })
  assert.match(text, /alice/)
  assert.match(text, /\| Maintainer \|/)
  assert.match(text, /\| Admin \|/)
})