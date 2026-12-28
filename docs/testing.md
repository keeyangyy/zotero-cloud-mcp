# 测试策略与验收

所有测试区分 PASS / FAIL / BLOCKED / NOT TESTED。离线测试使用 mock fetch，不访问真实 Zotero API；真实 API 验收通过已部署 Worker + 真实 Zotero Key 执行。

## 1. 离线单元测试（`npm test`）

`node --test tests/*.test.ts`，共 27 项，当前全部 PASS：

| 文件 | 覆盖内容 |
| --- | --- |
| `tests/cursor.test.ts` | cursor 往返、非法 cursor、查询指纹不匹配 |
| `tests/schema.test.ts` | Zotero Schema v42 的 itemType 校验、按类型字段校验、白名单与系统字段拦截 |
| `tests/zotero.test.ts` | 认证头、URL、库版本解析、401/403→PERMISSION_DENIED、GET 重试 429/5xx、写入不重放、listPage、批量写入解析 |
| `tests/tools.test.ts` | 14 个工具的参数组装、返回归一化、分页游标、错误映射、写前校验、写后重读验证、批量部分失败 |

## 2. 类型检查（`npm run check`）

`tsc --noEmit`，当前 PASS。

## 3. Miniflare 集成测试（`npm run integration`）

`wrangler deploy --dry-run --outdir dist` 打包后用 Miniflare 加载 Worker：
- 匿名访问 `/mcp` → 401；无效 Bearer → 401；
- `/.well-known/oauth-authorization-server` → 200 且 `scopes_supported` 包含 `zotero:library`；
- 当前 PASS。`outboundService` 指向 500，确保测试不会访问真实外部服务。

## 4. 真实 Zotero API 验收（端到端）

2026-12-29 通过已部署 Worker（`https://zotero-cloud-mcp.keeyangyy.workers.dev`）+ 真实 OAuth 授权 + 真实 Zotero Key 执行。完整证据见 [docs/acceptance-report.md](acceptance-report.md)。测试创建专用临时笔记、标签、分类与临时 Book 条目，验收后在 Zotero Web Library 回收站中永久删除，未修改任何原有论文；清理后库统计回到基线（items/top 725、collections 146、tags 322、top notes 11）。

| # | 验收项 | 状态 |
| --- | --- | --- |
| 1 | 搜索真实 MZM Bias Control 论文 | PASS（127 条结果，返回 10 条含标题/作者/年份/摘要） |
| 2 | 按分类筛选论文 | PASS（total_results=16 与分类 num_items 一致） |
| 3 | 读取完整论文元数据 | PASS |
| 4 | 读取 Zotero 全文索引 | PASS（自动选择唯一 PDF 附件，25669 字符） |
| 5 | 分段读取长文本 | PASS（1000+1000 拼接一致，尾部 has_more=false） |
| 6 | 读取历史笔记 | PASS（24555 字符；短 note 未过滤） |
| 7 | 读取 PDF 高亮和批注 | PASS（5 条 annotation，position 解析为对象） |
| 8 | 创建测试笔记并读回 | PASS（verified=true） |
| 9 | 添加测试标签并读回 | PASS（含重复跳过） |
| 10 | 创建测试分类并归档测试条目 | PASS（create/add/rename/replace/remove） |
| 11 | 版本冲突返回 412 | PASS（update_note 与 update_item 均返回 VERSION_CONFLICT） |
| 12 | 验证用户确认策略 | PASS（工具层：描述含确认要求、无 confirmed 参数；ChatGPT 对话层：先展示预览等待“确认”后再调用 update_note，见 acceptance-report A17） |
| 13 | 清理所有测试对象 | PASS（回收站永久删除；统计回归基线） |
| 14 | ChatGPT 网页端实际调用核心工具 | PASS（8 个只读工具 + create_note / add_tags / update_note 经 ChatGPT 实际调用；update_item / manage_collection / set_item_collections 由 MCP 脚本真实验收 PASS） |

科研场景端到端测试（A/B/C：搜索 → 读批注与全文并分析偏置控制结构/反馈信号/控制算法 → 写分析笔记并加 “Bias Control” 标签）已在 ChatGPT 网页端执行并 PASS；ChatGPT 生成的测试笔记随后已从回收站永久删除，库统计回到基线。详细证据见 [docs/acceptance-report.md](acceptance-report.md) §2.1。

### 执行方式与注意事项

- 使用临时 OAuth 客户端（DCR + PKCE S256），在浏览器完成 Worker 同意页与 GitHub 授权，取得 token 后通过 MCP 客户端调用已部署 Worker。
- 真实 API 写入测试对象：测试笔记、测试标签、测试分类、临时 Book 条目；清理用 Zotero Web Library（回收站 → Delete Permanently），不通过 MCP 删除工具，不触碰用户原有回收站条目。
- 临时 OAuth token/脚本仅存放于本地 tmp 验收目录，不进入仓库；报告不含 Key、Token、OAuth secret、User ID 等。

## 5. 真实 API 已知事实（前期 T01–T18 实测，2026-12-28）

- Zotero Web API v3 认证与读写：Library/Notes/Write 权限已验证。
- `/items/{attachmentKey}/file`、`/file/view`、`/file/view/url` 均 404（坚果云 WebDAV 模式）→ 不做 PDF 原文件接口。
- `/fulltext` 成功返回 `{content, indexedPages, totalPages}`；不存在 key 404 `Item does not exist`，无索引 404 `Not found`。
- 写端点：POST/PATCH 返回 200/204 + `Last-Modified-Version`；PATCH 带 `If-Unmodified-Since-Version`，过期返回 412（`Item has been modified since specified version (expected X, found Y)`）。
- `Zotero-Write-Token` 5–32 字符（32 位 hex 已验证）。
- 分页：limit 最大 100（101 被截为 100）、`Link` 头、`Total-Results` 可用；全量 3375 items 遍历无重复。
- `annotation` 的 `parentItem` 指向 attachment，不是论文。
