# grape-kit 工具面速查（67 工具）

## 用户声音
| 工具 | 用途 |
|---|---|
| grape_voice_capture | 从对话提取一条 grape 相关 complaint/wish/error_report：先返回本地脱敏预览，用户明确确认后传 confirm=true 才提交 POST /api/feedback（app_id=grape-kit、origin=conversation、显式 repo_key） |
| grape_voice_mine | 只读查询自己的反馈（GET /api/feedback/mine，page/size 有界）：仅渲染 id/kind/status/issue_number/created_at/title，不回显 description 正文；无记录如实说明并给下一步 |
| grape_voice_retract | 撤回单条反馈（DELETE /api/feedback/{id}，id 必填正整数）：⚠️ 必须先向用户确认；缺省/confirm=false 只返回预览零 DELETE，confirm=true 才删；撤回不删已建 issue，不自动重试，401/403/404/429 映射下一步 |

## Grape 会话（用户级 grape_ 专属；tk_/tko_ 返回 required_auth）
| 工具 | 用途 |
|---|---|
| grape_list_chat_conversations | 列最近 20 条会话（只读，无分页，不输出 user_gitcode_token） |
| grape_ensure_issue_chat | 幂等 ensure issue 会话（⚠️ 需用户确认；deleted=true 明示不自动重建并给深链/WebUI/CLI） |
| grape_get_chat_messages | 读历史消息（只读；before 翻页、默认约 50 条、conversation 白名单、marker 绝对链接、长正文超 3000 字截断告警） |
| grape_send_chat_message | 发送消息（⚠️ 需用户确认；error receipt 渲染 error_code/engine_guide） |
| grape_wait_chat_reply | 轮询 task 状态（只读；timeout≤300s、interval 1.5–2s；done/error/cancelled/not_found、timedOut） |
| grape_recall_chat_message | 撤回本人消息（⚠️ 需用户确认；软删同轮回复并终止执行；native-only） |

## 流水线触发与跟踪
| 工具 | 用途 |
|---|---|
| grape_trigger_pipeline | 触发 issue 流水线，返回 seq（⚠️ 需用户确认） |
| grape_wait_task | 阻塞等任务终态（默认 300s） |
| grape_get_task_status | 按 seq 查任务状态（超时后复查用） |
| grape_get_pipeline_info | 看 issue 节点链 vod→issue→coding→qa→sre |
| grape_get_pipeline_roadmap | 看仓库级场景蓝图 |
| grape_cancel_issue / grape_resume_issue / grape_start_issue / grape_confirm_done | 流水线生命周期（⚠️ 均需用户确认） |

## Issue 与仓库
| 工具 | 用途 |
|---|---|
| grape_list_my_issues | 列我的 issue（领任务入口） |
| grape_list_issues | 列仓库 issue 及流水线状态 |
| grape_get_issue_detail | 读 issue 详情（含验收要求，实现前必读） |
| grape_get_issue_events | 读事件历史（QA 打回/评论/交接回环入口） |
| grape_create_issue | 建 issue（⚠️ 需用户确认） |
| grape_list_managed_repos | 列已纳管仓库 |
| grape_list_repos_member | 列我有权限的仓库 |
| grape_get_repo_dashboard | 仓库仪表盘（运行汇总、状态统计） |
| grape_get_repo_project_info | 仓库项目信息（语言/框架/结构） |
| grape_host_repo / grape_sync_repos | 纳管/同步仓库（⚠️ 需用户确认） |

## 场景与模板
| 工具 | 用途 |
|---|---|
| grape_list_scenes | 列场景市场 |
| grape_apply_scene | 应用场景到仓库（⚠️ 需用户确认） |
| grape_set_repo_scene | 设仓库默认场景（⚠️ 需用户确认） |
| grape_list_project_templates / grape_create_project | 模板建仓（⚠️ 建仓需确认） |

## 知识与技能
| 工具 | 用途 |
|---|---|
| grape_list_knowledge / grape_get_knowledge_detail | 知识库检索/详情 |
| grape_list_skills / grape_get_skill_detail / grape_search_skills | 技能库 |
| grape_upload_skill / grape_update_skill / grape_convert_skill | 技能上载/更新/转换（⚠️ 需确认） |
| grape_search | 全局搜索（event/repo/agent，不支持 issue） |
| grape_review_pass / grape_review_reject | 评审通过/打回（⚠️ 需确认） |

## 端云协同（takeover 六件套）
| 工具 | 用途 |
|---|---|
| grape_takeover_start | 发起接管（原子让渡，签发 tko_ 12h 凭据） |
| grape_takeover_context | 取接管上下文（task_id/prompt/日志/env） |
| grape_takeover_progress | 回报本地进度（云端面板可见） |
| grape_takeover_finish | 两阶段交回（request-finish → 用户确认 → finish） |
| grape_takeover_abort | 放弃接管、让渡回流水线（链不断；需用户确认） |
| grape_takeover_status | 会话状态/列表；单查带 renew 续期 |

## 本机生命周期
| 工具 | 用途 |
|---|---|
| grape_kit_install / grape_kit_uninstall | 安装/卸载（--target 指定宿主） |
| grape_kit_upgrade / grape_kit_version / grape_kit_check_update | 升级/版本/更新检查 |
| grape_worker_onboard | 本机接入为 Grape Worker（打印安装命令，用户亲跑） |
