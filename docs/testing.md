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

通过已部署 Worker（`https://zotero-cloud-mcp.keeyangyy.workers.dev`）+ 真实 OAuth 授权 + 真实 Zotero Key 执行。测试创建专用临时笔记/标签/分类并清理，不修改原有论文。

验收项（对应规范 §11）：

| # | 验收项 | 状态 |
| --- | --- | --- |
| 1 | 搜索真实 MZM Bias Control 论文 | 待执行 |
| 2 | 按分类筛选论文 | 待执行 |
| 3 | 读取完整论文元数据 | 待执行 |
| 4 | 读取 Zotero 全文索引 | 待执行 |
| 5 | 分段读取长文本 | 待执行 |
| 6 | 读取历史笔记 | 待执行 |
| 7 | 读取 PDF 高亮和批注 | 待执行 |
| 8 | 创建测试笔记并读回 | 待执行 |
| 9 | 添加测试标签并读回 | 待执行 |
| 10 | 创建测试分类并归档测试条目 | 待执行 |
| 11 | 版本冲突返回 412 / VERSION_CONFLICT | 待执行 |
| 12 | 验证用户确认策略 | 待执行（服务端仅工具描述约束，对话层待 ChatGPT 验收） |
| 13 | 清理所有测试对象 | 待执行 |
| 14 | ChatGPT 网页端实际调用核心工具 | 待执行（P5，需要用户配合） |

科研场景端到端测试（A/B/C）也将记录在 `docs/acceptance-report.md`。

## 5. 真实 API 已知事实（前期 T01–T18 实测，2026-12-28）

- Zotero Web API v3 认证与读写：Library/Notes/Write 权限已验证。
- `/items/{attachmentKey}/file`、`/file/view`、`/file/view/url` 均 404（坚果云 WebDAV 模式）→ 不做 PDF 原文件接口。
- `/fulltext` 成功返回 `{content, indexedPages, totalPages}`；不存在 key 404 `Item does not exist`，无索引 404 `Not found`。
- 写端点：POST/PATCH 返回 200/204 + `Last-Modified-Version`；PATCH 带 `If-Unmodified-Since-Version`，过期返回 412（`Item has been modified since specified version (expected X, found Y)`）。
- `Zotero-Write-Token` 5–32 字符（32 位 hex 已验证）。
- 分页：limit 最大 100（101 被截为 100）、`Link` 头、`Total-Results` 可用；全量 3375 items 遍历无重复。
- `annotation` 的 `parentItem` 指向 attachment，不是论文。
