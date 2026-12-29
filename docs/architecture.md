# 架构

## 总览

```
ChatGPT 网页端（自定义 MCP 连接器）
  │  Streamable HTTP + OAuth 2.1（动态客户端注册 + PKCE S256）
  ▼
Cloudflare Worker: zotero-cloud-mcp
  ├─ OAuthProvider（@cloudflare/workers-oauth-provider）
  │    ├─ /authorize  → 同意页 → GitHub OAuth App 登录
  │    ├─ /callback   → GitHub 用户 ID 白名单（ALLOWED_GITHUB_USER_ID）
  │    ├─ /oauth/token、/oauth/register、/.well-known/*（OAuth 元数据）
  │    └─ /mcp        → 校验 OAuth token + props.userId
  ├─ MCP Server（@modelcontextprotocol/server + agents/mcp/server）
  │    └─ 14 个工具（src/tools.ts）
  └─ ZoteroClient（src/zotero.ts）
       └─ Zotero Web API v3：{ZOTERO_BASE_URL}/users/{ZOTERO_USER_ID}/...（默认 `https://api.zotero.org`）
```

- `src/index.ts`：配置完整性检查（缺失返回 503 Not configured）与 OAuthProvider 装配。
- `src/auth.ts`：授权确认页、GitHub OAuth 回调、白名单校验（复用已验证的 PKCE/状态/回调校验模式）。
- `src/server.ts`：MCP tool 注册；统一把 envelope 以 JSON 文本 + `structuredContent` 返回；失败时 `isError: true`。
- `src/tools.ts`：14 个工具的业务逻辑。
- `src/zotero.ts`：Zotero HTTP 客户端（认证头、超时、重试、错误映射、分页、批量写入解析）。
- `src/errors.ts`、`src/cursor.ts`、`src/normalize.ts`、`src/schema.ts`、`src/schema-data.ts`：错误封装、游标、字段归一化、官方 Schema v42 校验数据。

## 请求流程（只读示例）

```
MCP tools/call search_items {query, collection_key, limit, cursor}
  → 校验参数（item_type 用 Schema 校验；limit 默认 20 最大 100）
  → cursor 解码（绑定查询指纹；不匹配返回 INVALID_ARGUMENT）
  → GET /users/{uid}/items/top 或 /collections/{key}/items/top?q=&qmode=&itemType=&tag=&sort=&direction=&start=&limit=
  → 汇总 Total-Results / Link(k=rel="next") / Last-Modified-Version
  → 归一化条目 → envelope
```

## 请求流程（写入示例）

```
update_note {note_key, content, expected_version}
  → GET 当前条目（确认存在且 itemType=note）
  → PATCH /users/{uid}/items/{note_key}
      If-Unmodified-Since-Version: expected_version
      body: { note: content }
  → 412 → VERSION_CONFLICT（不覆盖）
  → 204/200 → GET 重读验证 note 内容一致 → envelope{verified:true}
```

## 分页与游标

- Zotero 侧使用 `limit`（≤100）+ `start`；`Total-Results` 与 `Link` 头的 `rel="next"` 判断 `has_more`。
- MCP 对外返回不透明 cursor：base64url(JSON `{v:1,f:查询指纹,s:start}`)，绑定查询条件，防止跨查询串页。
- `list_collections` 需要读取全量 collections（分页拉取，上限 2000）后在服务端构建树/路径并做本地分页；`list_tags` 直接翻页透传。
- 子条目/批注批量读取（`get_children`、`get_notes`、`get_annotations`）内部按 100/页拉全，上限 2000，超出返回 `RESPONSE_TOO_LARGE`。

## 超时、重试与并发

- 单次 Zotero 请求超时 15s（`AbortSignal.timeout`）。
- 仅 GET 请求允许重试（最多 3 次）：网络错误/超时/5xx 退避重试；429 仅在 `Retry-After` ≤ 3s 时有限重试，否则返回 `RATE_LIMITED`。
- 写入请求永不自动重试；412 永不自动覆盖。
- 批量写入（`add_tags`、`set_item_collections`）并发上限 4（每项独立读-改-写、独立版本检查、逐项报告）。
- 响应体超过约 4M 字符返回 `RESPONSE_TOO_LARGE`。

## 缓存

第一版**不引入缓存**：避免跨 isolate 失效问题，保证写入后立即重读一致；仅保留 `meta.library_version`（来自 `Last-Modified-Version`）为后续 since 增量同步预留。

## 关键设计决定（与接口规范 v0.2 的偏差记录）

1. `search_items.collection_key`：Zotero 不支持作 `/items` 查询参数，改走 `/collections/{key}/items/top`（保留 `q/qmode/itemType/tag/sort/direction/limit/start`）。
2. `search_items` 不计算 `has_pdf`：返回 `meta.numChildren` → `num_children`（含笔记/批注），避免逐篇 children 请求。
3. `update_item`：Zotero 无 `year` 字段；`year` 作为别名映射到 `date`（4 位年份），白名单字段经过 Schema 校验。
4. `create_note`：Zotero note 无 title 字段；`title` 以 `<h1>` 写入 `note` HTML 首行；`item_key` 可选（省略创建独立笔记）。
5. `get_notes`/`get_annotations`：`item_key` 与 `note_key`/`attachment_key` 至少提供一个，避免全库扫描。
6. Worker 入口使用 GitHub OAuth 白名单（与既有 matlab-mcp / nutstore-mcp 模式一致），不引入静态令牌。
7. 不提供任何删除工具（DELETE 仅用于端到端测试清理脚本）。
