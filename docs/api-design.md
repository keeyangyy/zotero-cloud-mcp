# 接口设计（zotero-cloud-mcp v0.2 实现）

所有参数使用 snake_case。工具通过 MCP `tools/call` 调用。

## 统一返回结构

成功：

```json
{
  "success": true,
  "data": {},
  "pagination": null,
  "meta": { "source": "zotero", "library_version": 37484 }
}
```

失败（MCP 结果同时置 `isError: true`）：

```json
{
  "success": false,
  "error": {
    "code": "FULLTEXT_NOT_INDEXED",
    "message": "No full-text index available for this attachment.",
    "retryable": false,
    "details": {}
  }
}
```

- 工具结果 `content[0]` 为上述 JSON 的文本；成功时同时提供 `structuredContent`（与 envelope 相同）。
- `meta.library_version` 取自 Zotero 响应头 `Last-Modified-Version`（无则为 null）。
- 统一错误码：`ITEM_NOT_FOUND`、`ATTACHMENT_NOT_FOUND`、`FULLTEXT_NOT_INDEXED`、`MULTIPLE_ATTACHMENTS`、`INVALID_ARGUMENT`、`PERMISSION_DENIED`、`VERSION_CONFLICT`、`RATE_LIMITED`、`UPSTREAM_ERROR`、`RESPONSE_TOO_LARGE`。

### 错误映射

| Zotero 情况 | 错误码 | retryable |
| --- | --- | --- |
| 404（具体资源） | `ITEM_NOT_FOUND` / `ATTACHMENT_NOT_FOUND` / collection 用 `ITEM_NOT_FOUND` | false |
| `/fulltext` 404 且 body 为 `Not found`（存在但无索引） | `FULLTEXT_NOT_INDEXED` | false |
| `/fulltext` 404 且 body 为 `Item does not exist` | `ATTACHMENT_NOT_FOUND` / `ITEM_NOT_FOUND` | false |
| 401/403 | `PERMISSION_DENIED` | false |
| 412 | `VERSION_CONFLICT` | false |
| 429 | `RATE_LIMITED`（details 含 `retry_after`） | true |
| 5xx / 网络超时 | `UPSTREAM_ERROR` | true |
| 400/409 | `INVALID_ARGUMENT` | false |
| 响应超限（> ~4M 字符）或子条目超过 2000 | `RESPONSE_TOO_LARGE` | false |

## 分页

- `pagination = { total_results, has_more, next_cursor }`；无分页的接口 `pagination: null`。
- `next_cursor` 是不透明 base64url 字符串，内含查询指纹与 `start`；`cursor` 与查询参数不匹配时返回 `INVALID_ARGUMENT`，需从第一页重新开始。
- Zotero `limit` 最大 100；`search_items` 默认 20 最大 100。

## A. 文献检索

### 5.1 `search_items`

参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `query` | string? | 关键词；空/省略时不传 `q`，配合默认 `sort=dateAdded&direction=desc` 为最近添加 |
| `qmode` | `titleCreatorYear` \| `everything`? | 默认 `titleCreatorYear`；全文搜索用 `everything` |
| `item_type` | string? | Zotero itemType（经 Schema 校验，如 `journalArticle`） |
| `collection_key` | string? | 分类筛选；走 `/collections/{key}/items/top` |
| `tag` | string? | 精确 tag 过滤 |
| `sort` | `dateAdded` \| `dateModified` \| `title` \| `creator` \| `date`? | 默认 `dateAdded` |
| `direction` | `asc` \| `desc`? | 默认 `desc` |
| `limit` | int? | 默认 20，最大 100（超出被截断为 100） |
| `cursor` | string? | 上一页 `next_cursor` |

返回 `data.items[]`：`item_key, item_type, title, creators[{creator_type,name}], year, date, DOI, publication, abstract, tags[], collections[], date_added, date_modified, version, num_children, url`。

说明：
- 只使用 Zotero 实际支持的查询参数（`q, qmode, itemType, tag, sort, direction, limit, start`），不承诺年份范围过滤。
- 不逐篇请求计算 PDF 状态；`num_children` 来自 `meta.numChildren`。
- `collection_key` 不存在时返回 `ITEM_NOT_FOUND`（details.collection_key）。

### 5.2 `get_item`

参数：`item_key`（8 位）。返回 `summarizeItem` 全部字段 + `short_title, language, extra, item_data`（完整 Zotero data）+ `item_meta`。不存在返回 `ITEM_NOT_FOUND`。

### 5.3 `list_collections`

参数：`parent_key?`、`recursive?`（默认 true）、`limit?`（默认 200，最大 500）、`cursor?`。

实现：分页读取全部 `/collections` 后在服务端建树（不依赖 Zotero 不存在的 parent 参数）。
返回 `data.collections[]`：`collection_key, name, parent_key, path, num_items, num_collections, version`，按 path 排序（`version` 供 `manage_collection(rename)` 的 `expected_version` 使用；已移至 Trash 的 collection 会被过滤，不出现在列表中）。
- `recursive=false` 只返回直接子级；`parent_key` 指定时返回其后代（不含自身）。
- 未知 `parent_key` 返回 `ITEM_NOT_FOUND`。

### 5.4 `list_tags`

参数：`query?`（映射 Zotero `q`）、`limit?`（默认 200，最大 500）、`cursor?`。
返回 `data.tags[]`：`tag, type, num_items`（来自 `meta.type`、`meta.numItems`）。

## B. 论文阅读

### 5.5 `get_children`

参数：`item_key`。
返回该条目全部子条目：`item_key, item_type, content_type, filename, link_mode, parent_item`。
- 内部翻页拉全（上限 2000，超出 `RESPONSE_TOO_LARGE`）。
- 不提供附件下载。
- 父条目不存在返回 `ITEM_NOT_FOUND`。

### 5.6 `get_fulltext`

参数：`item_key`（父论文或附件 key）、`attachment_key?`、`offset?`（默认 0）、`max_chars?`（默认 20000，最大 30000，超出截断）。

实现：
1. `attachment_key` 指定时：GET `/items/{attachment_key}` 确认存在且为 attachment（否则 `ATTACHMENT_NOT_FOUND` / `INVALID_ARGUMENT`）。
2. 仅 `item_key`：GET 该条目；如果自身是 attachment 直接用；否则读取 children，筛 `contentType == application/pdf`（或 contentType 缺失且文件名 `.pdf`）的附件：
   - 0 个 → `ATTACHMENT_NOT_FOUND`（message: No PDF attachment found）
   - >1 个 → `MULTIPLE_ATTACHMENTS`，`details.candidates=[{attachment_key, filename, content_type, link_mode}]`
   - 1 个 → 自动选择
3. GET `/items/{attachment_key}/fulltext`；404 `Not found` → `FULLTEXT_NOT_INDEXED`；404 `Item does not exist` → `ATTACHMENT_NOT_FOUND`。
4. 服务端切片（offset/max_chars）；`offset` 是 MCP 服务端分段，不是 Zotero 原生字符范围请求。

返回 `data`：`attachment_key, content, indexed_pages, total_pages, total_chars, offset, returned_chars, has_more, next_offset, index_incomplete, index_note`。
- `index_incomplete = indexed_pages < total_pages`，为 true 时 `index_note` 提示索引不完整。
- 不返回 PDF 原文件。

### 5.7 `get_notes`

参数：`item_key?`、`note_key?`（至少一个）、`limit?`（默认 20，最大 100）、`cursor?`。

- `note_key`：直接读取单条 note（非 note 返回 `INVALID_ARGUMENT`），返回 `note_key, parent_item, note(完整 HTML), version, date_added, date_modified, tags`。
- `item_key`：读取 children 中 `itemType == note` 的笔记并分页；**不过滤阅读器产生的短 note**。
- 两者都为空 → `INVALID_ARGUMENT`。

### 5.8 `get_annotations`

参数：`item_key?`、`attachment_key?`（至少一个）、`annotation_type?`、`limit?`（默认 100，最大 500）、`cursor?`。

实现：
- `attachment_key`：确认是 attachment → 读取其 children 中的 annotation。
- `item_key`：若自身是 attachment 则同上；否则读取 children 得到所有 attachment key（并发上限 4），分别读取 annotation children。
- 按 `annotation_type`（不区分大小写）过滤；按 `annotationSortIndex` 排序后分页。

返回 `data.annotations[]`：`annotation_key, annotation_type, annotation_text, annotation_comment, annotation_page_label, annotation_position(解析为对象或原字符串), parent_item`（通常为 attachment key）。

## C. 文献整理

### 5.9 `create_note`

参数：`item_key?`（省略创建独立笔记）、`title`、`content`（HTML）、`tags?`（字符串数组）。
- **标题处理**：Zotero note 无 title 字段，`title` 转义后以 `<h1>…</h1>\n` 前置写入 `note` HTML。
- POST `/items`，body `[{itemType:"note", note: html, tags, parentItem?}]`，带 `Zotero-Write-Token`。
- 创建后 GET 重新读取并校验 `data.note === html`；失败返回 `UPSTREAM_ERROR`。
- 返回 `note_key, parent_item, note, version, date_added, date_modified, tags, title, verified:true`。
- 可直接执行，不覆盖已有 Note。

### 5.10 `update_note`

参数：`note_key`、`content`（新 HTML）、`expected_version`（整数）。

- 先 GET 确认是 note；然后 PATCH `/items/{note_key}`，body `{note: content}`，header `If-Unmodified-Since-Version: expected_version`。
- 412 → `VERSION_CONFLICT`，停止且不覆盖。
- 204/200 后 GET 重读验证内容一致；返回 `note_key, parent_item, note, version, date_added, date_modified, tags, verified:true`。
- **必须先向用户展示修改预览并取得明确同意**（工具描述约束）。

### 5.11 `add_tags`

参数：`item_keys`（1–20 个）、`tags`（去重、去空白、单 tag ≤100 字符、≤50 个）。

- 只添加不删除；对每个条目 GET 当前 tags → 合并（大小写不敏感判重，保留已有 tag 对象与 type）→ PATCH `{tags: merged}`，header `If-Unmodified-Since-Version: 当前读到的 version`。
- 写入后 GET 重读验证所有请求标签均存在。
- 单项结果：`{item_key, success:true, changed, added[], already_present[], version, verified?}` 或 `{item_key, success:false, error:{code,message,retryable,details}}`。
- 全部成功：`success:true, data:{results, succeeded, failed:0}`；任一失败：`success:false`，`error.code` 取首个失败项的错误码，`error.details` 含 `results/succeeded/failed`。
- 可并发（≤4），可直接执行。

### 5.12 `update_item`

参数：`item_key`、`changes`（字段→值的对象）、`expected_version`（整数）。

- 只允许白名单 + 当前 itemType 的 Schema 字段：
  `title, date, DOI, abstractNote, shortTitle, url, accessDate, language, rights, extra, archive, archiveID, archiveLocation, libraryCatalog, callNumber, publisher, place, publicationTitle, proceedingsTitle, bookTitle, conferenceName, volume, issue, pages, edition, section, partNumber, partTitle, series, seriesTitle, seriesNumber, journalAbbreviation, ISSN, ISBN, citationKey, PMID, PMCID, reportNumber, reportType, institution, university, thesisType, repository, genre, type, number, versionNumber`。
- 特殊：`year` 为别名 → 映射到 `date`（4 位年份字符串/数字）；同时给 `date` 与 `year` 报错；字段必须在当前 itemType 的 Schema 字段表中。
- 系统字段（`key, version, itemType, dateAdded, dateModified, tags, collections, relations, creators, parentItem, note, linkMode, contentType, filename`）及其他未在白名单的字段 → `INVALID_ARGUMENT`。
- 值必须为字符串（`year` 除外）；`title`/`date` 不允许空串；不允许 `note`/`attachment`/`annotation` 类型（笔记用 `update_note`）。
- PATCH 只提交 `changes` 中出现的字段（未提供字段不会被清空），带 `If-Unmodified-Since-Version`。
- 412 → `VERSION_CONFLICT`；成功后 GET 重读逐字段校验，返回 `item_key, updated_fields[], version, verified:true, item(summary)`。
- **必须先向用户展示字段变更并取得明确同意**。

### 5.13 `manage_collection`

参数：`action`（`create` | `rename`）、`collection_key?`、`name`、`parent_key?`、`expected_version?`。

- `create`：POST `/collections`，body `[{name, parentCollection: parent_key ?? false}]`，带 `Zotero-Write-Token`；`parent_key` 存在性先校验；重新 GET 校验 name/parent。可直接执行。
- `rename`：要求 `collection_key`、`expected_version`；PATCH `/collections/{key}` body `{name}`，带 `If-Unmodified-Since-Version`；412 → `VERSION_CONFLICT`；重新 GET 校验。**必须先向用户确认**。
- 不提供删除 Collection。

### 5.14 `set_item_collections`

参数：`item_keys`（1–20）、`collection_keys`（`replace` 可为空）、`operation`（`add` | `remove` | `replace`）、`expected_versions?`（item_key→version）。

- `add`/`replace` 先读取全量 collections 校验所有 `collection_keys` 存在（缺失 → `INVALID_ARGUMENT`，details.missing_collection_keys）。
- 每个条目：GET → 校验顶层（有 `parentItem` 的条目返回 `INVALID_ARGUMENT`）→ 计算目标 collections：
  - `add`：当前 + 新增去重
  - `remove`：当前 - 移除项
  - `replace`：`collection_keys` 去重（可为空）
- 无变化时 `changed:false` 不发 PATCH；有变化时 PATCH `{collections: target}`，header `If-Unmodified-Since-Version: expected_versions[key] ?? 读取到的 version`；412 → 该项 `VERSION_CONFLICT`；成功后 GET 重读集合相等校验。
- 逐项报告；任一失败整体 `success:false`，error.code 为首个失败项的 code，details 含 results/succeeded/failed。
- `add` 可直接执行；`remove`/`replace` 需用户确认。

## 写入安全总则

- 所有修改已有对象的请求都带 `If-Unmodified-Since-Version`；412 停止、重新读取；不自动覆盖。
- 所有 POST 创建请求带 `Zotero-Write-Token`（32 位 hex）。
- 所有写入成功后重新读取验证。
- 批量写入逐项报告，部分失败不报告整体成功。
- 不开放删除论文/笔记/Collection/标签。
- 对话层确认与服务端强制授权不是同一回事；工具不提供 `confirmed=true` 参数以免模型绕过确认。
