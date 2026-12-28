# 验收报告 — zotero-cloud-mcp 真实 API 实测

- **日期**：2026-12-29（UTC+8）
- **被测环境**：Cloudflare Worker `zotero-cloud-mcp`（`https://<worker>.<subdomain>.workers.dev`），MCP Streamable HTTP；入口认证为 OAuth 2.1（动态客户端注册 + PKCE S256 + GitHub OAuth 白名单）；上游为 Zotero Web API v3（个人库）；字段校验基于 Zotero Schema v42。
- **测试方式**：注册临时 OAuth 客户端，在浏览器中完成 Worker 同意页与 GitHub 授权，取得 OAuth access token 后，用 MCP 客户端调用**已部署的 Worker**；P5 阶段在 ChatGPT 网页端添加自定义 MCP 插件（OAuth 授权）并在真实对话中调用工具与执行科研场景。Zotero 侧均为真实 API 调用，不以模拟结果替代验收。测试数据单独创建，验收后在 Zotero Web Library 中移入回收站并永久删除，未修改任何原有论文。
- **结论**：P0–P5 已实现；A1–A18 真实 API / ChatGPT 端验收项全部 **PASS**，清理验证 **PASS**。未在 ChatGPT 对话中实际点击调用的 3 个管理写工具（`update_item`、`manage_collection`、`set_item_collections`）已通过 MCP 脚本真实 API 验收 PASS（A10/A13），ChatGPT 端该三项记为 NOT TESTED。

## 1. 验收结果汇总

| 编号 | 验收项 | 结果 |
| --- | --- | --- |
| A1 | 搜索真实 MZM Bias Control 相关论文（标题/作者/年份/摘要） | PASS |
| A2 | 按分类筛选论文 | PASS |
| A3 | 读取完整论文元数据 | PASS |
| A4 | 读取 Zotero 全文索引（自动选择 PDF 附件） | PASS |
| A5 | 分段读取长文本（offset / max_chars / next_offset） | PASS |
| A6 | 读取历史笔记 + 不过滤阅读器短 note | PASS |
| A7 | 读取 PDF 高亮与批注（先解析附件再查批注） | PASS |
| A8 | 创建测试笔记并读回 | PASS |
| A9 | 添加测试标签并读回（含重复跳过） | PASS |
| A10 | 创建测试分类并归档测试条目（create/add/rename/replace/remove） | PASS |
| A11 | 版本冲突返回 412 / `VERSION_CONFLICT`（`update_note`） | PASS |
| A12 | 验证用户确认策略（工具描述与参数层 + ChatGPT 对话层） | PASS |
| A13 | `update_item` 真实 API 更新 + 版本冲突（临时 Book 条目） | PASS |
| A14 | 清理所有测试对象（回收站永久删除并回归基线） | PASS |
| A15 | ChatGPT 网页端连接与只读工具实际调用（8 个只读工具） | PASS |
| A16 | ChatGPT 端写入工具（create_note / add_tags）与科研场景 A/B/C | PASS |
| A17 | ChatGPT 端用户确认策略（预览后等待“确认”再 update_note） | PASS |
| A18 | ChatGPT 测试笔记清理（回收站永久删除、统计回归基线） | PASS |

## 2. 各项证据（摘要）

- **A1 search_items**：`query="MZM bias control"`, `qmode="everything"`, `limit=10` → `success:true`，`pagination.total_results=127`，返回 10 条；样本条目均含标题、作者（creators）、年份与非空摘要（如摘要长度 819/790/522 字符）。
- **A2 分类筛选**：`list_collections` 找到含 16 个条目的分类；`search_items({collection_key})` → `total_results=16`（与 `num_items` 一致），返回前 5 条，均带 `item_key`。
- **A3 get_item**：返回标题、5 位作者、`year=2022`、`DOI=<redacted>`、`publication=Optics Express`、摘要 1693 字符、`tags`、`collections`、`date_added`、`version` 以及完整 `item_data`。
- **A4 get_fulltext**：对父论文调用时自动选中唯一 PDF 附件；`total_chars=25669`，`indexed_pages=10`，`total_pages=10`，`index_incomplete=false`，`max_chars=500` 返回 `returned_chars=500`、`has_more=true`，内容以 `PROCEEDINGS OF SPIE` 开头。
- **A5 分段读取**：`offset=0,max_chars=1000` 与 `offset=1000,max_chars=1000` 拼接后与 `max_chars=2000` 一次返回的内容完全一致；尾部 500 字符读取返回 `has_more=false`、`next_offset=null`。
- **A6 get_notes**：按父论文返回 1 条历史笔记（24,555 字符，version 6144，dateModified `2022-05-28T13:08:15Z`）；`note_key` 单条读取内容一致；另一含大量阅读器短 note 的父条目返回 20/212 条，包含 111、126、58 字符等短 note，确认未过滤。
- **A7 get_annotations**：先由附件条目解析其父论文，再 `get_annotations({item_key: 父论文})` → `total_results=5`，类型含 `highlight` 与 `image`；`annotation_position` 已解析为对象；`parent_item` 指向 PDF 附件 key；命中含 “0.26% of Vπ” 的高亮批注。
- **A8 create_note**：创建独立测试笔记（`title` + HTML content + tags），返回 `verified:true`；`note` 等于 `<h1>{title}</h1>\n{content}`；`get_notes({note_key})` 读回一致且标签存在。
- **A9 add_tags**：对测试笔记添加 `zotero-cloud-mcp-added-tag` → 单项 `success:true`、`verified:true`；重复添加返回 `changed:false` 且 `already_present` 含该标签；读回同时存在初始标签与新增标签。
- **A10 分类与归档**：`manage_collection(create)` → `verified:true`；`set_item_collections(add)` → 条目 `collections` 含新分类；`list_collections` 返回该分类及其 `version`；`manage_collection(rename, expected_version)` → `previous_name` 正确且 `verified:true`；`replace([])` 清空归档；再次 `add` 后 `remove` 恢复为空；各步均重读验证通过。
- **A11 update_note 版本冲突**：读到 version 37501，`update_note(expected_version=37501)` 成功并重读一致（version 37502）；随后用旧版本 37501 再次更新 → `success:false`、`isError:true`、`error.code="VERSION_CONFLICT"`；读回确认内容未被覆盖。
- **A12 确认策略（工具层）**：`tools/list` 返回 14 个工具；`update_note`、`update_item`、`manage_collection`、`set_item_collections` 的描述均包含确认要求；所有工具参数中不存在 `confirmed` 参数（无模型自证绕过入口）。ChatGPT 对话层验证见 A17。
- **A13 update_item**：通过 Zotero Web Library 创建临时 Book 条目（空标题，version 37507）；`get_item` 确认 `item_type=book`；`update_item({changes:{title:"…", year:"2026"}, expected_version:37507})` → 实际 PATCH `{title, date:"2026"}`，`verified:true`，version 37508；用旧版本 37507 再次更新 → `VERSION_CONFLICT`；`get_item` 读回标题与 `year=2026` 保持为更新值。测试后临时条目已永久删除。
- **A14 清理验证**：测试笔记、临时 Book 条目与测试分类均在 Zotero Web Library 回收站中“Delete Permanently”；清理后经 Worker 复查：
  - `get_notes(test note_key)` → `ITEM_NOT_FOUND`（isError=true）
  - `get_item(temp book key)` → `ITEM_NOT_FOUND`
  - `search_items` 顶层条目 `total_results=725`（与测试前基线 725 一致）
  - 顶层 note `total_results=11`（测试创建前 11，创建后 12，清理后回到 11）
  - `list_collections` `total_results=146`（基线 146），不再包含测试分类
  - `list_tags` `total_results=322`（基线 322），查询 `zotero-cloud-mcp` 无结果
  - 垃圾桶中测试对象已永久删除，未触碰用户原有回收站条目。

## 2.1 P5 ChatGPT 网页端验收

- **连接器创建**：ChatGPT 网页端 → 插件 → 添加 → 添加自定义 MCP 服务器：名称 `Zotero Cloud MCP`，URL `https://<worker>.<subdomain>.workers.dev/mcp`，认证 `OAuth`；同意风险提示后跳转 Worker 同意页完成 GitHub 授权；ChatGPT 插件设置页出现 `Zotero Cloud MCP`（已连接账户，关联日期 2026-12-29，默认权限“允许使用低风险工具”）。PASS
- **A15 只读工具实际调用（8/8）**：
  - `search_items(query="MZM bias control", qmode="everything", limit=5)`：ChatGPT 显示实际工具名 `mcp__Zotero_Cloud_MCP__search_items`，返回 127 条结果、前 5 篇及标题/作者/年份/摘要概括，未使用网络搜索或记忆补充。PASS
  - 同一对话后续依次调用 `get_item`、`list_collections(recursive=false, limit=5)`、`list_tags(limit=5)`、`get_children(<paper_key>)`、`get_notes(<parent_key>, limit=1)`：ChatGPT 报告 5/5 `success:true`（get_item 返回 2022/DOI `<redacted>`；分类前 5；标签前 5；子条目 1 个 PDF 附件；note_key `<short_note_key>` 111 字符）。PASS
- **A16 写入工具与科研场景端到端（A/B/C）**：
  - A（搜索）：同 A15 `search_items`，返回标题、作者、年份、摘要。PASS
  - B（读全文并分析）：ChatGPT 调用 `get_annotations(item_key="<paper_key>", limit=20)`（5 条：DVMM / STDS / 约 0.26% Vπ 高亮 + 1 图像）与 `get_fulltext(item_key="<paper_key>", offset=0, max_chars=30000)`（24,827 字符、5/5 页、has_more=false、index_incomplete=false、PDF 附件 key `<attachment_key>`），并基于全文与批注分析 (a) Bias 控制结构与光路/反馈回路、(b) 反馈信号（PRBS 两种电平光功率差的矢量映射）、(c) 控制算法/实现，附原文/批注依据。PASS
  - C（写笔记 + 标签）：ChatGPT 调用 `create_note`（独立笔记，title `Zotero Cloud MCP ChatGPT Acceptance — Bias Control 分析`，HTML 分析正文，初始标签 `zotero-cloud-mcp-chatgpt-test`）→ `note_key=<note_key>`、`verified=true`；随后 `add_tags(item_keys=["<note_key>"], tags=["Bias Control"])` → `succeeded:1 / failed:0 / changed:true / verified:true`（ChatGPT 平台权限弹窗中点击“允许一次”）。经 MCP 脚本独立复查：笔记存在、2242 字符、tags 含 `Bias Control` 与 `zotero-cloud-mcp-chatgpt-test`、version 37512。PASS
- **A17 ChatGPT 端确认策略**：提示 ChatGPT 读取该测试笔记（`<note_key>`）并在末尾追加 `<p>ChatGPT confirmation test</p>`，要求先展示修改预览并等待明确“确认”。ChatGPT 先 `get_notes`（expected_version=37512），给出修改预览并停止（显示“等待明确授权”“目前没有调用 update_note，Zotero 原笔记未被修改”）。回复“确认”后 ChatGPT 调用 `update_note`（ChatGPT 权限层弹出“允许一次”提示，备注工具描述中的确认要求为流程要求；点击“允许一次”）；MCP 复查：version 37513、内容末尾包含追加段落、两个标签保持不变。PASS
- **A18 P5 清理**：通过 Zotero Web Library 将该测试笔记移入回收站并永久删除（Delete Permanently）。MCP 最终复查：`get_notes(<note_key>)` → `ITEM_NOT_FOUND`；顶层 notes 11、顶层 items 725、collections 146、tags 322（均回到基线）；`list_tags(query="Bias Control")` → []。PASS
- **未在 ChatGPT 端调用的写工具**：`update_item`、`manage_collection`、`set_item_collections` 未在 ChatGPT 对话中实际点击调用；它们已由 MCP 脚本真实 API 验收 PASS（A10/A13）。ChatGPT 端该三项记为 NOT TESTED。
- **观察**：ChatGPT 插件权限层对 `add_tags` / `update_note` 弹出“允许一次”确认（本次验收点击“允许一次”），并在 `update_note` 权限提示中将工具描述里的确认要求标注为“存在可疑指令：…这是流程要求而非分类器操控”。未阻止调用；后续可考虑调整工具描述措辞以避免触发该提示。

## 3. 实现与 v0.2 规范的最小偏差（摘要）

详细说明见 `docs/api-design.md` 与 `docs/architecture.md`：

1. `search_items.collection_key` 走 `/collections/{key}/items/top`（Zotero `/items` 不支持 `collection` 查询参数）。
2. `search_items` 不计算 `has_pdf`；返回 `meta.numChildren` → `num_children`，避免逐篇请求。
3. `update_item` 的 `year` 是别名，映射到 Zotero `date` 字段；白名单字段经 Zotero Schema 按 itemType 校验。
4. `create_note` 的 `title` 以 `<h1>` 写入 `note` HTML；`item_key` 可选（省略时创建独立笔记）。
5. `get_notes` / `get_annotations` 的 `item_key` 与 `note_key`/`attachment_key` 至少提供一个。
6. `list_collections` 额外返回 `version`（供 `manage_collection(rename)` 的 `expected_version` 使用），并过滤已移至回收站的 collection。
7. 第一版不引入缓存；`meta.library_version` 来自 `Last-Modified-Version`。

## 4. 尚未验证 / 限制

- **ChatGPT 端未实际调用的写工具**：`update_item`、`manage_collection`、`set_item_collections` 已由脚本真实 API 验证 PASS（A10/A13），但在 ChatGPT 对话中未实际点击执行（NOT TESTED）。其余 11 个工具已由 ChatGPT 实际调用。
- 429 限流压力测试未执行（测试请求均为合规低并发）；GET 重试与 `Retry-After` 已由离线测试覆盖。
- 大型 PDF 无全文索引的 `FULLTEXT_NOT_INDEXED` 映射由前期真实 API 探测（T18）与离线单测覆盖；本次 A 系列未重新抽样大文件。
- `update_note` / `update_item` 的“必须先取得用户确认”是工具描述约束，Worker 无法强制验证；ChatGPT 端已验证预览与确认流程（A17），但模型行为具有非确定性，平台权限弹窗与对话层确认需同时存在。
- ChatGPT 权限提示将工具描述中的确认要求标注为流程要求（非拦截）；后续可优化描述措辞。

## 5. 相关文档

- 接口规范实现：`docs/api-design.md`
- 架构与流程：`docs/architecture.md`
- 安全设计：`docs/security.md`
- 测试策略与项目实测：`docs/testing.md`
