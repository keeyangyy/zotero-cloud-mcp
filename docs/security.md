# 安全设计

## 边界

- 只访问个人 Zotero Library（`/users/{ZOTERO_USER_ID}/...`）；不访问 Group Library。
- 不提供 PDF 原文件下载/解析；`get_fulltext` 只返回 Zotero 全文索引文本。
- 不提供删除工具（删除论文、笔记、Collection、标签均不可通过 MCP 执行）。
- 不接入坚果云 WebDAV，不保存 PDF 副本，不引入数据库/向量服务。
- 不把未实测功能报告为已完成。

## 认证与授权

### ChatGPT → Worker

- 使用 `@cloudflare/workers-oauth-provider` 提供 OAuth 2.1（动态客户端注册 + PKCE S256 + 资源元数据发现）。
- Scope：`zotero:library`（必需），可附带 `offline_access`。
- 授权确认页 `/authorize`：
  - 校验 `redirect_uri`（仅允许 HTTPS 或本机 loopback HTTP，禁止 userinfo/空格/反斜杠/锚点等）；
  - 要求 `code_challenge_method=S256` 且存在 `code_challenge`；
  - 只接受注册过的客户端及已登记的 redirect URI；
  - 展示接收方 origin / 客户端自报名称 / 客户端 ID / 回调地址，要求用户点击“同意并用 GitHub 验证”。
- `/callback` 通过 GitHub OAuth App 登录，只放行 GitHub 数字 ID 等于 `ALLOWED_GITHUB_USER_ID` 的账号；随后完成 OAuth 授权并 303 回客户端。
- `/mcp` 的 apiHandler 再次校验 OAuth token 的 `props.userId === ALLOWED_GITHUB_USER_ID` 与路径 `/mcp`。

### Worker → Zotero

- `ZOTERO_API_KEY` 只存在 Cloudflare Secrets；通过请求头 `Zotero-API-Key` 发送到配置的 `ZOTERO_BASE_URL`（默认 `https://api.zotero.org`）。
- 不通过工具参数传递 API Key；User ID 在服务端配置（`ZOTERO_USER_ID`）。
- 建议 Zotero Key 权限：Library Read + Write + Notes（不需要 Files）；只读/写入用途明确。

## 密钥管理

| 名称 | 位置 | 是否可入库 |
| --- | --- | --- |
| `ZOTERO_API_KEY` | Cloudflare Worker Secret | 否 |
| `GITHUB_CLIENT_SECRET` | Cloudflare Worker Secret | 否 |
| `GITHUB_CLIENT_ID` / `ALLOWED_GITHUB_USER_ID` / `ZOTERO_USER_ID` / `ZOTERO_BASE_URL` / `ORIGIN` | `wrangler.local.jsonc`（gitignored）或 Worker vars | 否（公开仓库只保留占位符） |
| `OAUTH_KV` 绑定 | Cloudflare KV namespace | 仅 ID 在本地配置 |

- `.gitignore` 排除 `wrangler.local.jsonc`、`.dev.vars*`、`.env*`、`node_modules/`、`dist/`、`.wrangler/`、`tmp/`。
- 文档、示例与测试不放真实 Key、User ID、KV ID；测试使用 mock fetch 或占位 key。
- 不输出 API Key / Cookie / OAuth Token；不在日志中打印请求头。

## 写入安全

- 所有修改已有对象的 PATCH 带 `If-Unmodified-Since-Version`；412 停止并重新读取，不自动覆盖。
- 所有 POST 创建带 `Zotero-Write-Token`（32 位 hex；实测 Zotero 要求长度 5–32，32 位 hex 有效）。
- 写入成功后重新读取验证（note 内容、tags、fields、collections、name/parent）。
- 批量写入逐项报告；部分失败返回 `success:false` 且 details 保留逐项结果。
- 不开放删除操作。

## 用户确认策略

直接执行：`create_note`、`add_tags`、`manage_collection(create)`、`set_item_collections(add)`。

必须先向用户展示预览并取得明确同意：`update_note`、`update_item`、`manage_collection(rename)`、`set_item_collections(remove|replace)`。

实现方式：工具描述明确要求模型先展示修改预览并等待用户同意；**不提供 `confirmed=true` 参数**（避免模型自证绕过）。注意：这是对话层约束，Worker 端无法独立验证用户授权；若未来需要服务端强制审批，需要引入独立审批机制（不在 v0.2 范围）。

## 数据与测试安全

- 验收测试不使用原有论文作为测试对象；只创建临时测试笔记/标签/分类并清理（清理用直接 API 脚本，不通过 MCP 删除工具）。
- 不把整份 PDF 转 Base64、不将 PDF 上传第三方。
- 不将个人库数据写入公开仓库文档/测试；验收报告脱敏（不含 Key、User ID、Cookie、OAuth Token）。
- 访问日志/遥测默认关闭（`observability.enabled=false`）。

## 已知限制

- 429 未做压力测试；仅实现有限重试（GET）+ `Retry-After` 识别。
- 大 PDF 可能无 Zotero 全文索引；`FULLTEXT_NOT_INDEXED` 如实返回。
- ChatGPT 网页端调用需要用户自行完成 OAuth 授权；测试用临时 Key 用完需撤销。
