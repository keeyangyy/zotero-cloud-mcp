# AGENTS.md — zotero-cloud-mcp 项目协作规范

## 项目定位

- Zotero 云端个人文献库的 MCP 服务（Cloudflare Worker + Streamable HTTP + OAuth）。
- 定位是 **Zotero Web API v3 的科研任务访问层**，优先稳定、简单、云端可用、ChatGPT 网页端真正能用。
- 非目标：PDF 解析、页面截图、公式提取、语义检索/Embedding/向量数据库、自建全文搜索引擎、坚果云 WebDAV、R2 存储、文献管理平台。**不要重新引入这些能力。**

## 文档入口

- 修改接口前先读：`docs/api-design.md`、`docs/security.md`
- 架构/流程：`docs/architecture.md`
- 测试与验收：`docs/testing.md`
- 验收结果：`docs/acceptance-report.md`

## 代码约定

- TypeScript + Cloudflare Worker（`src/`），ESM，`strict`。
- 所有工具返回统一 envelope（`success/data/pagination/meta` 或 `success:false,error`），见 `src/errors.ts`。
- 所有 Zotero 请求走 `src/zotero.ts` 的 `ZoteroClient`；不要在工具里直接 `fetch` Zotero。
- 错误码只用 `src/errors.ts` 的 `ErrorCode` 集合；不新增未记录的码。
- 写入必须：
  - `PATCH` 带 `If-Unmodified-Since-Version`；
  - 新建（POST items/collections）带 `Zotero-Write-Token`（32 位 hex，`randomWriteToken()`）；
  - 412 时停止并返回 `VERSION_CONFLICT`，禁止自动重试覆盖；
  - 成功后重新读取验证。
- 不暴露删除工具；不访问 Group Library；不返回 PDF 原文件。
- 不逐篇请求做 N+1（例如不要为 `search_items` 逐条查 `has_pdf`）。
- 字段校验使用 `src/schema-data.ts`（由 `npm run schema` 从 Zotero 官方 Schema 生成），不要手改。
- 新增/修改工具时：同步更新 `docs/api-design.md`，并在 `tests/tools.test.ts` 增加离线用例。

## 本地配置与密钥

- `wrangler.local.jsonc` 已在 `.gitignore`，包含真实 ORIGIN、Zotero User ID、GitHub User ID、Client ID、KV ID；**禁止提交**。
- 禁止把 `ZOTERO_API_KEY`、`GITHUB_CLIENT_SECRET` 或任何 API Key / Token 写进仓库、日志、测试快照或文档；文档与示例一律用占位符。
- 本地测试用 `tests/mock.ts` 的假 `fetch` 注入，不访问真实 Zotero API。
- 真实 API 验收测试使用专用测试数据并清理；不得修改用户原有论文/笔记/分类/标签。

## 常用命令

```powershell
npm run check        # TypeScript 类型检查
npm test             # 离线单元测试（node --test tests/*.test.ts）
npm run integration  # wrangler dry-run bundle + Miniflare worker 测试
npm run schema       # 重新生成 src/schema-data.ts（需要网络）
```

改动后至少跑：`npm run check`、`npm test`、`npm run integration`。

## 部署约定

- 部署目标：`wrangler.local.jsonc` 中的 `name` / `ORIGIN`；部署前确认目标地址。
- 不随意改动 GitHub OAuth App / KV / Worker 名称；不提交 `dist/`、`.wrangler/`、`node_modules/`。
- 公开仓库内容必须脱敏：不含真实 User ID、Key、带个人信息的派生数据。
