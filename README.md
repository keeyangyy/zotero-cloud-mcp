# zotero-cloud-mcp

个人 Zotero 云端文献库的 MCP 服务：运行在 Cloudflare Worker 上，使用 Streamable HTTP + GitHub OAuth 白名单认证，供 ChatGPT 网页端自定义 MCP 连接器使用。

本项目是 **Zotero Web API v3 的科研任务访问层**，只读元数据、Zotero 原生全文索引、笔记与 PDF 批注，并提供受版本保护的安全写入；不重新实现 Zotero 的文献管理功能。

## 功能

14 个 MCP 工具：

| 分类 | 工具 |
| --- | --- |
| 文献检索 | `search_items`、`get_item`、`list_collections`、`list_tags` |
| 论文阅读 | `get_children`、`get_fulltext`、`get_notes`、`get_annotations` |
| 文献整理 | `create_note`、`update_note`、`add_tags`、`update_item`、`manage_collection`、`set_item_collections` |

不提供：PDF 原文件下载、PDF 解析/页面截图/公式提取、向量检索/Embedding、坚果云 WebDAV、删除条目/笔记/分类/标签、Group Library 访问。

## 架构

```
ChatGPT (MCP Streamable HTTP + OAuth)
        ↓
Cloudflare Worker
  ├─ @cloudflare/workers-oauth-provider（OAuth 2.1 / 动态客户端注册 / PKCE S256）
  ├─ GitHub OAuth 登录 + ALLOWED_GITHUB_USER_ID 白名单
  └─ MCP Server（14 个工具）→ Zotero Web API v3（个人库）
```

- Zotero API Key 与 GitHub OAuth Client Secret 只存 Cloudflare Secrets，不写入仓库。
- 只访问个人 Library，不访问 Group Library。
- 写入工具使用 `If-Unmodified-Since-Version` 乐观锁，412 时停止不覆盖；新建请求带 `Zotero-Write-Token`（32 位 hex）。
- 所有写入完成后重新读取验证。

## 部署

前置：Node.js ≥ 24、Cloudflare 账号（已启用 workers.dev）、GitHub 账号、Zotero API Key。

1. 安装依赖并验证：

   ```powershell
   npm install
   npm run check
   npm test
   npm run integration
   ```

2. 创建 OAuth 专用 KV：

   ```powershell
   npx wrangler kv namespace create zotero-cloud-mcp-oauth
   ```

3. 创建 GitHub OAuth App（GitHub → Settings → Developer settings → OAuth Apps → New OAuth App）：
   - Homepage URL：`https://<worker-name>.<subdomain>.workers.dev`
   - Authorization callback URL：`https://<worker-name>.<subdomain>.workers.dev/callback`

4. 复制 `wrangler.jsonc` 为 `wrangler.local.jsonc`（已在 `.gitignore` 中），填写：
   - `vars.ORIGIN`：Worker 源地址，例如 `https://zotero-cloud-mcp.<subdomain>.workers.dev`
   - `vars.ZOTERO_BASE_URL`：上游 Zotero Web API 基址，模板已填 `https://api.zotero.org`；换源时修改（HTTPS，无查询参数）
   - `vars.ZOTERO_USER_ID`：Zotero 数字用户 ID（可用 `curl -H "Zotero-API-Key: <key>" https://api.zotero.org/keys/current` 查看返回的 `userID`）
   - `vars.ALLOWED_GITHUB_USER_ID`：允许登录的 GitHub 数字 ID（`gh api user --jq .id`）
   - `vars.GITHUB_CLIENT_ID`：GitHub OAuth App 的 Client ID
   - `kv_namespaces[0].id`：上一步创建的 KV namespace ID，binding 必须为 `OAUTH_KV`

5. 部署 Worker：

   ```powershell
   npx wrangler deploy --config wrangler.local.jsonc
   ```

6. 写入两个 Secret（二选一：`wrangler secret put` 或 Cloudflare Dashboard → Worker → Settings → Variables and secrets）：
   - `ZOTERO_API_KEY`：Zotero 专用 API Key（建议权限：Library Read + Write + Notes，不需要 Files）
   - `GITHUB_CLIENT_SECRET`：GitHub OAuth App 的 Client Secret

7. 验证配置：

   - `GET https://<worker>/mcp`（无 token）应返回 401；
   - `GET https://<worker>/.well-known/oauth-authorization-server` 应返回 200，且 `scopes_supported` 含 `zotero:library`；
   - 缺少任一配置时返回 503 `Not configured`。

8. 在 ChatGPT 网页端添加自定义 MCP 连接器：
   - URL：`https://<worker>/mcp`
   - 认证方式：OAuth（动态客户端注册 + PKCE）
   - 授权时需要 GitHub 登录，仅 `ALLOWED_GITHUB_USER_ID` 对应的账号能通过。

## 开发

```powershell
npm run dev          # wrangler dev --config wrangler.local.jsonc（本地 127.0.0.1:8787）
npm run check        # tsc --noEmit
npm test             # node --test tests/*.test.ts（离线单元测试）
npm run integration  # 打包 + Miniflare 验证 OAuth 发现与未授权拒绝
npm run schema       # 从 https://api.zotero.org/schema 重新生成 src/schema-data.ts
```

Schema 数据由 Zotero 官方 Schema（当前 version 42）生成，`update_item` 的字段白名单与 itemType 字段校验完全基于该数据。

## 文档

- [docs/architecture.md](docs/architecture.md) — 架构与请求流程
- [docs/api-design.md](docs/api-design.md) — 工具接口、返回结构、错误码与分页
- [docs/security.md](docs/security.md) — 认证、密钥管理与写入安全
- [docs/testing.md](docs/testing.md) — 测试策略与验收
- [docs/acceptance-report.md](docs/acceptance-report.md) — 真实 API 与 ChatGPT 网页端实测验收报告

## 已知限制

- Zotero `/items/{attachmentKey}/file` 等 PDF 原文件端点在坚果云 WebDAV 同步模式下不可用（实测 404），因此不提供 PDF 下载/解析。
- Zotero 全文索引由 Zotero 服务端生成，部分大型 PDF 可能没有索引（返回 `FULLTEXT_NOT_INDEXED`）或只覆盖部分页面（`index_incomplete: true`）。
- `search_items` 返回 `num_children`，不计算 `has_pdf`（避免逐篇额外请求）。
- `update_note` / `update_item` / `manage_collection(rename)` / `set_item_collections(remove|replace)` 的“先确认后执行”是对话层约束，无法在 Worker 端独立验证用户授权。
- 工具不提供删除操作；测试数据清理需在 Zotero 端手动完成或用专用脚本。

## License

MIT
