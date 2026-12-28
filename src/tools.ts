import { AppError, ok, fail, type Envelope, type ErrorCode, type Pagination } from './errors.ts'
import { encodeCursor, decodeCursor } from './cursor.ts'
import {
  ZoteroClient,
  upstreamFailure,
  randomWriteToken,
  parseBatchSuccess,
  type ZoteroItem,
  type QueryValue,
} from './zotero.ts'
import { validateItemType, fieldAllowedForItemType, EDITABLE_FIELDS } from './schema.ts'
import { summarizeItem, detailItem, notePayload, parseJsonOrString } from './normalize.ts'

// ---------------------------------------------------------------------------
// Shared argument helpers
// ---------------------------------------------------------------------------

const KEY_RE = /^[A-Za-z0-9]{8}$/
const SORT_FIELDS = new Set(['dateAdded', 'dateModified', 'title', 'creator', 'date'])
const DIRECTIONS = new Set(['asc', 'desc'])

function requireKey(value: unknown, name: string): string {
  if (typeof value !== 'string' || !KEY_RE.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${name} must be an 8-character Zotero key.`, {
      details: { [name]: value ?? null },
    })
  }
  return value.toUpperCase()
}

function optionalKey(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return requireKey(value, name)
}

function clampLimit(value: unknown, def: number, max: number): number {
  if (value === undefined || value === null) return def
  const n = Number(value)
  if (!Number.isFinite(n)) throw new AppError('INVALID_ARGUMENT', 'limit must be a number.')
  return Math.min(Math.max(Math.trunc(n), 1), max)
}

function requireVersion(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new AppError('INVALID_ARGUMENT', `${name} must be a non-negative integer.`)
  }
  return value
}

function requireText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('INVALID_ARGUMENT', `${name} must be a non-empty string.`)
  }
  if (value.length > maxLength) {
    throw new AppError('INVALID_ARGUMENT', `${name} exceeds maximum length ${maxLength}.`)
  }
  return value
}

function normalizeTagList(value: unknown, maxTags = 50): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new AppError('INVALID_ARGUMENT', 'tags must be an array of strings.')
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== 'string') throw new AppError('INVALID_ARGUMENT', 'Each tag must be a string.')
    const tag = raw.trim()
    if (!tag) throw new AppError('INVALID_ARGUMENT', 'Tag must not be empty.')
    if (tag.length > 100) throw new AppError('INVALID_ARGUMENT', 'Tag exceeds maximum length 100.')
    const lower = tag.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(tag)
  }
  if (out.length > maxTags) throw new AppError('INVALID_ARGUMENT', `At most ${maxTags} tags are allowed.`)
  return out
}

function normalizeKeyList(value: unknown, name: string, max: number, allowEmpty = false): string[] {
  if (!Array.isArray(value)) throw new AppError('INVALID_ARGUMENT', `${name} must be an array of Zotero keys.`)
  if (!allowEmpty && value.length === 0) {
    throw new AppError('INVALID_ARGUMENT', `${name} must contain at least one key.`)
  }
  if (value.length > max) {
    throw new AppError('INVALID_ARGUMENT', `${name} allows at most ${max} entries.`)
  }
  const out: string[] = []
  for (const raw of value) {
    const key = requireKey(raw, name)
    if (!out.includes(key)) out.push(key)
  }
  return out
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  async function worker(): Promise<void> {
    while (true) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  }
  const workerCount = Math.min(Math.max(limit, 1), items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

async function fetchItem(
  client: ZoteroClient,
  key: string,
  notFoundCode: 'ITEM_NOT_FOUND' | 'ATTACHMENT_NOT_FOUND' = 'ITEM_NOT_FOUND',
): Promise<{ item: ZoteroItem; res: Awaited<ReturnType<ZoteroClient['request']>> }> {
  const res = await client.request(`/items/${key}`)
  if (res.status === 404) {
    throw new AppError(
      notFoundCode,
      notFoundCode === 'ATTACHMENT_NOT_FOUND' ? `Attachment ${key} not found.` : `Item ${key} not found.`,
      { details: { item_key: key } },
    )
  }
  if (res.status !== 200) throw upstreamFailure(res)
  return { item: res.json<ZoteroItem>(), res }
}

async function fetchCollection(
  client: ZoteroClient,
  key: string,
): Promise<{ collection: ZoteroItem; res: Awaited<ReturnType<ZoteroClient['request']>> }> {
  const res = await client.request(`/collections/${key}`)
  if (res.status === 404) {
    throw new AppError('ITEM_NOT_FOUND', `Collection ${key} not found.`, { details: { collection_key: key } })
  }
  if (res.status !== 200) throw upstreamFailure(res)
  return { collection: res.json<ZoteroItem>(), res }
}

function isPdfAttachment(data: Record<string, any> | undefined): boolean {
  const contentType = typeof data?.contentType === 'string' ? data.contentType.toLowerCase() : ''
  if (contentType === 'application/pdf') return true
  const filename = typeof data?.filename === 'string' ? data.filename.toLowerCase() : ''
  return contentType === '' && filename.endsWith('.pdf')
}

function attachmentCandidate(item: ZoteroItem): Record<string, unknown> {
  return {
    attachment_key: item.key ?? item.data?.key,
    filename: item.data?.filename ?? null,
    content_type: item.data?.contentType ?? null,
    link_mode: item.data?.linkMode ?? null,
  }
}

function setEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((v) => set.has(v))
}

interface BatchItemResult {
  item_key: string
  success: boolean
  error?: { code: ErrorCode; message: string; retryable: boolean; details: Record<string, unknown> }
}

function batchEnvelope(
  results: Array<Record<string, unknown> & BatchItemResult>,
  libraryVersions: number[],
): Envelope {
  const failed = results.filter((r) => !r.success)
  const libraryVersion = libraryVersions.length ? Math.max(...libraryVersions) : null
  if (failed.length === 0) {
    return ok({ results, succeeded: results.length, failed: 0 }, { libraryVersion })
  }
  const first = failed[0].error ?? { code: 'UPSTREAM_ERROR' as ErrorCode, message: 'Unknown error' }
  return fail(
    new AppError(first.code, `${failed.length} of ${results.length} item(s) failed: ${first.message}`, {
      details: {
        succeeded: results.length - failed.length,
        failed: failed.length,
        results,
      },
    }),
  )
}

function makeErrorPayload(error: unknown) {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, retryable: error.retryable, details: error.details }
  }
  return {
    code: 'UPSTREAM_ERROR' as ErrorCode,
    message: error instanceof Error ? error.message : 'Unexpected error',
    retryable: false,
    details: {},
  }
}

// ---------------------------------------------------------------------------
// A. 文献检索
// ---------------------------------------------------------------------------

export interface SearchItemsArgs {
  query?: string
  qmode?: string
  item_type?: string
  collection_key?: string
  tag?: string
  sort?: string
  direction?: string
  limit?: number
  cursor?: string
}

export async function searchItems(client: ZoteroClient, args: SearchItemsArgs): Promise<Envelope> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  const qmode = args.qmode ?? 'titleCreatorYear'
  if (qmode !== 'titleCreatorYear' && qmode !== 'everything') {
    throw new AppError('INVALID_ARGUMENT', 'qmode must be titleCreatorYear or everything.')
  }
  const itemType = args.item_type ? validateItemType(args.item_type) : undefined
  const collectionKey = optionalKey(args.collection_key, 'collection_key')
  const tag = typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim() : undefined
  const sort = args.sort ?? 'dateAdded'
  if (!SORT_FIELDS.has(sort)) {
    throw new AppError('INVALID_ARGUMENT', `sort must be one of: ${[...SORT_FIELDS].join(', ')}.`)
  }
  const direction = args.direction ?? 'desc'
  if (!DIRECTIONS.has(direction)) throw new AppError('INVALID_ARGUMENT', 'direction must be asc or desc.')
  const limit = clampLimit(args.limit, 20, 100)

  const filterKey = JSON.stringify({
    endpoint: 'search_items',
    query,
    qmode: query ? qmode : null,
    item_type: itemType ?? null,
    collection_key: collectionKey ?? null,
    tag: tag ?? null,
    sort,
    direction,
  })
  const start = args.cursor ? decodeCursor(args.cursor, filterKey) : 0

  const path = collectionKey ? `/collections/${collectionKey}/items/top` : '/items/top'
  const queryParams: Record<string, QueryValue> = { sort, direction }
  if (query) {
    queryParams.q = query
    queryParams.qmode = qmode
  }
  if (itemType) queryParams.itemType = itemType
  if (tag) queryParams.tag = tag

  let page
  try {
    page = await client.listPage<ZoteroItem>(path, queryParams, start, limit)
  } catch (err) {
    if (collectionKey && err instanceof AppError && err.code === 'ITEM_NOT_FOUND') {
      throw new AppError('ITEM_NOT_FOUND', `Collection ${collectionKey} not found.`, {
        details: { collection_key: collectionKey },
      })
    }
    throw err
  }
  const items = page.items.map(summarizeItem)
  const hasMore = page.hasMore && items.length > 0
  const pagination: Pagination = {
    total_results: page.total,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(filterKey, start + items.length) : null,
  }
  return ok({ items }, { pagination, libraryVersion: page.libraryVersion })
}

export interface GetItemArgs {
  item_key: string
}

export async function getItemTool(client: ZoteroClient, args: GetItemArgs): Promise<Envelope> {
  const key = requireKey(args.item_key, 'item_key')
  const { item, res } = await fetchItem(client, key)
  return ok(detailItem(item), { libraryVersion: res.libraryVersion })
}

export interface ListCollectionsArgs {
  parent_key?: string
  recursive?: boolean
  limit?: number
  cursor?: string
}

function collectionKeyOf(c: ZoteroItem): string {
  return c.key ?? c.data?.key ?? ''
}

function collectionParentOf(c: ZoteroItem): string | null {
  const p = c.data?.parentCollection
  return typeof p === 'string' && p ? p : null
}

function isDeletedCollection(c: ZoteroItem): boolean {
  const d = c.data?.deleted
  return d === true || d === 1 || d === '1'
}

async function fetchAllCollections(client: ZoteroClient) {
  const all = await client.fetchAllPages<ZoteroItem>('/collections', {}, 2000)
  return { ...all, items: all.items.filter((c) => !isDeletedCollection(c)) }
}

export async function listCollections(client: ZoteroClient, args: ListCollectionsArgs): Promise<Envelope> {
  const parentKey = optionalKey(args.parent_key, 'parent_key')
  if (args.recursive !== undefined && typeof args.recursive !== 'boolean') {
    throw new AppError('INVALID_ARGUMENT', 'recursive must be a boolean.')
  }
  const recursive = args.recursive ?? true
  const limit = clampLimit(args.limit, 200, 500)
  const filterKey = JSON.stringify({ endpoint: 'list_collections', parent_key: parentKey ?? null, recursive })
  const start = args.cursor ? decodeCursor(args.cursor, filterKey) : 0

  const all = await fetchAllCollections(client)
  const byKey = new Map<string, ZoteroItem>()
  for (const c of all.items) byKey.set(collectionKeyOf(c), c)

  if (parentKey && !byKey.has(parentKey)) {
    throw new AppError('ITEM_NOT_FOUND', `Collection ${parentKey} not found.`, {
      details: { collection_key: parentKey },
    })
  }

  const pathCache = new Map<string, string>()
  function pathOf(key: string): string {
    const cached = pathCache.get(key)
    if (cached !== undefined) return cached
    const names: string[] = []
    const seen = new Set<string>()
    let current: string | null = key
    while (current && byKey.has(current) && !seen.has(current)) {
      seen.add(current)
      const c = byKey.get(current)!
      names.unshift(String(c.data?.name ?? ''))
      current = collectionParentOf(c)
    }
    const path = names.join(' / ')
    pathCache.set(key, path)
    return path
  }

  function inScope(key: string): boolean {
    const node = byKey.get(key)!
    if (!parentKey) {
      return recursive ? true : collectionParentOf(node) === null
    }
    let parent = collectionParentOf(node)
    let depth = 0
    while (parent && depth < 100) {
      if (parent === parentKey) return true
      if (!recursive) return false
      const parentNode = byKey.get(parent)
      if (!parentNode) break
      parent = collectionParentOf(parentNode)
      depth++
    }
    return false
  }

  const filtered = all.items
    .filter((c) => inScope(collectionKeyOf(c)))
    .map((c) => ({
      collection_key: collectionKeyOf(c),
      name: String(c.data?.name ?? ''),
      parent_key: collectionParentOf(c),
      path: pathOf(collectionKeyOf(c)),
      num_items: typeof c.meta?.numItems === 'number' ? c.meta.numItems : null,
      num_collections: typeof c.meta?.numCollections === 'number' ? c.meta.numCollections : null,
      version: c.version ?? c.data?.version ?? null,
    }))
    .sort((a, b) => a.path.localeCompare(b.path))

  const page = filtered.slice(start, start + limit)
  const hasMore = page.length > 0 && start + page.length < filtered.length
  const pagination: Pagination = {
    total_results: filtered.length,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(filterKey, start + page.length) : null,
  }
  return ok({ collections: page }, { pagination, libraryVersion: all.libraryVersion })
}

export interface ListTagsArgs {
  query?: string
  limit?: number
  cursor?: string
}

export async function listTags(client: ZoteroClient, args: ListTagsArgs): Promise<Envelope> {
  const query = typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined
  const limit = clampLimit(args.limit, 200, 500)
  const filterKey = JSON.stringify({ endpoint: 'list_tags', query: query ?? null })
  const start = args.cursor ? decodeCursor(args.cursor, filterKey) : 0

  const page = await client.listPage<any>(
    '/items/tags',
    query ? { q: query } : {},
    start,
    limit,
  )
  const tags = page.items.map((t: any) => ({
    tag: typeof t?.tag === 'string' ? t.tag : '',
    type: typeof t?.meta?.type === 'number' ? t.meta.type : null,
    num_items: typeof t?.meta?.numItems === 'number' ? t.meta.numItems : null,
  }))
  const hasMore = page.hasMore && tags.length > 0
  const pagination: Pagination = {
    total_results: page.total,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(filterKey, start + tags.length) : null,
  }
  return ok({ tags }, { pagination, libraryVersion: page.libraryVersion })
}

// ---------------------------------------------------------------------------
// B. 论文阅读
// ---------------------------------------------------------------------------

export interface GetChildrenArgs {
  item_key: string
}

export async function getChildren(client: ZoteroClient, args: GetChildrenArgs): Promise<Envelope> {
  const key = requireKey(args.item_key, 'item_key')
  await fetchItem(client, key)
  const all = await client.fetchAllPages<ZoteroItem>(`/items/${key}/children`, {}, 2000)
  const children = all.items.map((c) => ({
    item_key: collectionKeyOf(c),
    item_type: c.data?.itemType ?? null,
    content_type: c.data?.contentType ?? null,
    filename: c.data?.filename ?? null,
    link_mode: c.data?.linkMode ?? null,
    parent_item: c.data?.parentItem ?? key,
  }))
  return ok({ children }, { libraryVersion: all.libraryVersion })
}

export interface GetFulltextArgs {
  item_key: string
  attachment_key?: string
  offset?: number
  max_chars?: number
}

export async function getFulltext(client: ZoteroClient, args: GetFulltextArgs): Promise<Envelope> {
  const itemKey = requireKey(args.item_key, 'item_key')
  const explicitAttachment = optionalKey(args.attachment_key, 'attachment_key')
  const offset = args.offset === undefined ? 0 : args.offset
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    throw new AppError('INVALID_ARGUMENT', 'offset must be a non-negative integer.')
  }
  let maxChars = 20000
  if (args.max_chars !== undefined) {
    if (typeof args.max_chars !== 'number' || !Number.isFinite(args.max_chars) || args.max_chars <= 0) {
      throw new AppError('INVALID_ARGUMENT', 'max_chars must be a positive number.')
    }
    maxChars = Math.min(Math.trunc(args.max_chars), 30000)
  }

  let attachmentKey: string
  let libraryVersion: number | null = null

  if (explicitAttachment) {
    const { item, res } = await fetchItem(client, explicitAttachment, 'ATTACHMENT_NOT_FOUND')
    if (item.data?.itemType !== 'attachment') {
      throw new AppError('INVALID_ARGUMENT', 'attachment_key does not refer to an attachment.', {
        details: { attachment_key: explicitAttachment },
      })
    }
    attachmentKey = explicitAttachment
    libraryVersion = res.libraryVersion
  } else {
    const { item, res } = await fetchItem(client, itemKey)
    libraryVersion = res.libraryVersion
    if (item.data?.itemType === 'attachment') {
      attachmentKey = itemKey
    } else {
      const all = await client.fetchAllPages<ZoteroItem>(`/items/${itemKey}/children`, {}, 2000)
      libraryVersion = all.libraryVersion ?? libraryVersion
      const candidates = all.items.filter(
        (c) => c.data?.itemType === 'attachment' && isPdfAttachment(c.data),
      )
      if (candidates.length === 0) {
        throw new AppError('ATTACHMENT_NOT_FOUND', 'No PDF attachment found for this item.', {
          details: { item_key: itemKey },
        })
      }
      if (candidates.length > 1) {
        throw new AppError('MULTIPLE_ATTACHMENTS', 'Multiple PDF attachments found; specify attachment_key.', {
          details: { item_key: itemKey, candidates: candidates.map(attachmentCandidate) },
        })
      }
      attachmentKey = collectionKeyOf(candidates[0])
    }
  }

  const ftRes = await client.request(`/items/${attachmentKey}/fulltext`)
  if (ftRes.status === 404) {
    const body = ftRes.text.trim().toLowerCase()
    if (body.includes('item does not exist')) {
      throw new AppError('ATTACHMENT_NOT_FOUND', `Attachment ${attachmentKey} not found.`, {
        details: { attachment_key: attachmentKey },
      })
    }
    throw new AppError('FULLTEXT_NOT_INDEXED', 'No full-text index available for this attachment.', {
      details: { attachment_key: attachmentKey },
    })
  }
  if (ftRes.status !== 200) throw upstreamFailure(ftRes)

  const json = ftRes.json<any>()
  const content = typeof json?.content === 'string' ? json.content : ''
  const totalChars = content.length
  const sliceStart = Math.min(offset, totalChars)
  const slice = content.slice(sliceStart, sliceStart + maxChars)
  const returnedChars = slice.length
  const hasMore = sliceStart + returnedChars < totalChars
  const indexedPages = typeof json?.indexedPages === 'number' ? json.indexedPages : null
  const totalPages = typeof json?.totalPages === 'number' ? json.totalPages : null
  const indexIncomplete =
    indexedPages !== null && totalPages !== null && indexedPages < totalPages

  return ok(
    {
      attachment_key: attachmentKey,
      content: slice,
      indexed_pages: indexedPages,
      total_pages: totalPages,
      total_chars: totalChars,
      offset,
      returned_chars: returnedChars,
      has_more: hasMore,
      next_offset: hasMore ? sliceStart + returnedChars : null,
      index_incomplete: indexIncomplete,
      index_note: indexIncomplete
        ? `Full-text index is incomplete: ${indexedPages} of ${totalPages} pages are indexed.`
        : null,
    },
    { libraryVersion: libraryVersion ?? ftRes.libraryVersion },
  )
}

export interface GetNotesArgs {
  item_key?: string
  note_key?: string
  limit?: number
  cursor?: string
}

export async function getNotes(client: ZoteroClient, args: GetNotesArgs): Promise<Envelope> {
  const noteKey = optionalKey(args.note_key, 'note_key')
  const itemKey = optionalKey(args.item_key, 'item_key')
  if (!noteKey && !itemKey) {
    throw new AppError('INVALID_ARGUMENT', 'Provide item_key or note_key.')
  }

  if (noteKey) {
    const { item, res } = await fetchItem(client, noteKey)
    if (item.data?.itemType !== 'note') {
      throw new AppError('INVALID_ARGUMENT', 'note_key does not refer to a note.', { details: { note_key: noteKey } })
    }
    return ok(notePayload(item), { libraryVersion: res.libraryVersion })
  }

  const limit = clampLimit(args.limit, 20, 100)
  const filterKey = JSON.stringify({ endpoint: 'get_notes', item_key: itemKey })
  const start = args.cursor ? decodeCursor(args.cursor, filterKey) : 0

  await fetchItem(client, itemKey!)
  const all = await client.fetchAllPages<ZoteroItem>(`/items/${itemKey}/children`, {}, 2000)
  const notes = all.items.filter((c) => c.data?.itemType === 'note')
  const page = notes.slice(start, start + limit).map(notePayload)
  const hasMore = page.length > 0 && start + page.length < notes.length
  const pagination: Pagination = {
    total_results: notes.length,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(filterKey, start + page.length) : null,
  }
  return ok({ notes: page }, { pagination, libraryVersion: all.libraryVersion })
}

export interface GetAnnotationsArgs {
  item_key?: string
  attachment_key?: string
  annotation_type?: string
  limit?: number
  cursor?: string
}

export async function getAnnotations(client: ZoteroClient, args: GetAnnotationsArgs): Promise<Envelope> {
  const itemKey = optionalKey(args.item_key, 'item_key')
  const attachmentKey = optionalKey(args.attachment_key, 'attachment_key')
  if (!itemKey && !attachmentKey) {
    throw new AppError('INVALID_ARGUMENT', 'Provide item_key or attachment_key.')
  }
  const annotationType =
    typeof args.annotation_type === 'string' && args.annotation_type.trim()
      ? args.annotation_type.trim().toLowerCase()
      : undefined
  const limit = clampLimit(args.limit, 100, 500)
  const filterKey = JSON.stringify({
    endpoint: 'get_annotations',
    item_key: itemKey ?? null,
    attachment_key: attachmentKey ?? null,
    annotation_type: annotationType ?? null,
  })
  const start = args.cursor ? decodeCursor(args.cursor, filterKey) : 0

  const attachmentKeys: string[] = []
  let libraryVersion: number | null = null

  if (attachmentKey) {
    const { item, res } = await fetchItem(client, attachmentKey, 'ATTACHMENT_NOT_FOUND')
    if (item.data?.itemType !== 'attachment') {
      throw new AppError('INVALID_ARGUMENT', 'attachment_key does not refer to an attachment.', {
        details: { attachment_key: attachmentKey },
      })
    }
    libraryVersion = res.libraryVersion
    attachmentKeys.push(attachmentKey)
  } else {
    const { item, res } = await fetchItem(client, itemKey!)
    libraryVersion = res.libraryVersion
    if (item.data?.itemType === 'attachment') {
      attachmentKeys.push(itemKey!)
    } else {
      const children = await client.fetchAllPages<ZoteroItem>(`/items/${itemKey}/children`, {}, 2000)
      libraryVersion = children.libraryVersion ?? libraryVersion
      for (const c of children.items) {
        if (c.data?.itemType === 'attachment') attachmentKeys.push(collectionKeyOf(c))
      }
    }
  }

  const lists = await mapLimit(attachmentKeys, 4, async (ak) => {
    const children = await client.fetchAllPages<ZoteroItem>(`/items/${ak}/children`, {}, 2000)
    if (children.libraryVersion !== null) {
      libraryVersion = Math.max(libraryVersion ?? 0, children.libraryVersion)
    }
    return children.items.filter((c) => c.data?.itemType === 'annotation')
  })

  let annotations = lists.flat()
  if (annotationType) {
    annotations = annotations.filter(
      (a) => String(a.data?.annotationType ?? '').toLowerCase() === annotationType,
    )
  }
  annotations.sort((a, b) => {
    const sa = String(a.data?.annotationSortIndex ?? '') + '|' + (a.key ?? '')
    const sb = String(b.data?.annotationSortIndex ?? '') + '|' + (b.key ?? '')
    return sa < sb ? -1 : sa > sb ? 1 : 0
  })

  const page = annotations.slice(start, start + limit).map((a) => ({
    annotation_key: collectionKeyOf(a),
    annotation_type: a.data?.annotationType ?? null,
    annotation_text: a.data?.annotationText ?? null,
    annotation_comment: a.data?.annotationComment ?? null,
    annotation_page_label: a.data?.annotationPageLabel ?? null,
    annotation_position: parseJsonOrString(a.data?.annotationPosition),
    parent_item: a.data?.parentItem ?? null,
  }))
  const hasMore = page.length > 0 && start + page.length < annotations.length
  const pagination: Pagination = {
    total_results: annotations.length,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(filterKey, start + page.length) : null,
  }
  return ok({ annotations: page }, { pagination, libraryVersion })
}

// ---------------------------------------------------------------------------
// C. 文献整理
// ---------------------------------------------------------------------------

export interface CreateNoteArgs {
  item_key?: string
  title: string
  content: string
  tags?: string[]
}

export async function createNote(client: ZoteroClient, args: CreateNoteArgs): Promise<Envelope> {
  const parentKey = optionalKey(args.item_key, 'item_key')
  const title = requireText(args.title, 'title', 500).trim()
  if (!title) throw new AppError('INVALID_ARGUMENT', 'title must not be empty.')
  const content = requireText(args.content, 'content', 1_000_000)
  const tags = normalizeTagList(args.tags)

  if (parentKey) {
    const { item } = await fetchItem(client, parentKey)
    if (item.data?.itemType === 'annotation') {
      throw new AppError('INVALID_ARGUMENT', 'Cannot attach a note to an annotation.', {
        details: { item_key: parentKey },
      })
    }
  }

  // Zotero notes have no title field; the title becomes the first heading in the HTML body.
  const html = `<h1>${escapeHtml(title)}</h1>\n${content}`
  const payload: Record<string, unknown> = {
    itemType: 'note',
    note: html,
    tags: tags.map((tag) => ({ tag })),
  }
  if (parentKey) payload.parentItem = parentKey

  const res = await client.request('/items', {
    method: 'POST',
    body: [payload],
    headers: { 'Zotero-Write-Token': randomWriteToken() },
  })
  const created = parseBatchSuccess(res)

  const reread = await client.request(`/items/${created.key}`)
  if (reread.status !== 200) {
    throw new AppError('UPSTREAM_ERROR', 'Created note could not be re-read for verification.', {
      retryable: true,
      details: { note_key: created.key, status: reread.status },
    })
  }
  const item = reread.json<ZoteroItem>()
  if (item.data?.note !== html) {
    throw new AppError('UPSTREAM_ERROR', 'Verification failed: note content mismatch after creation.', {
      details: { note_key: created.key },
    })
  }
  return ok({ ...notePayload(item), title, verified: true }, { libraryVersion: reread.libraryVersion })
}

export interface UpdateNoteArgs {
  note_key: string
  content: string
  expected_version: number
}

export async function updateNote(client: ZoteroClient, args: UpdateNoteArgs): Promise<Envelope> {
  const noteKey = requireKey(args.note_key, 'note_key')
  const content = requireText(args.content, 'content', 1_000_000)
  const expectedVersion = requireVersion(args.expected_version, 'expected_version')

  const { item } = await fetchItem(client, noteKey)
  if (item.data?.itemType !== 'note') {
    throw new AppError('INVALID_ARGUMENT', 'note_key does not refer to a note.', { details: { note_key: noteKey } })
  }

  const res = await client.request(`/items/${noteKey}`, {
    method: 'PATCH',
    body: { note: content },
    headers: { 'If-Unmodified-Since-Version': String(expectedVersion) },
  })
  if (res.status === 412) {
    throw new AppError(
      'VERSION_CONFLICT',
      'Note has been modified since expected_version; re-read it and confirm with the user before retrying.',
      { details: { note_key: noteKey, expected_version: expectedVersion, upstream: res.text.slice(0, 300) } },
    )
  }
  if (res.status === 404) {
    throw new AppError('ITEM_NOT_FOUND', `Note ${noteKey} not found.`, { details: { note_key: noteKey } })
  }
  if (res.status !== 204 && res.status !== 200) throw upstreamFailure(res)

  const reread = await client.request(`/items/${noteKey}`)
  if (reread.status !== 200) {
    throw new AppError('UPSTREAM_ERROR', 'Updated note could not be re-read for verification.', {
      retryable: true,
      details: { note_key: noteKey, status: reread.status },
    })
  }
  const itemAfter = reread.json<ZoteroItem>()
  if (itemAfter.data?.note !== content) {
    throw new AppError('UPSTREAM_ERROR', 'Verification failed: note content mismatch after update.', {
      details: { note_key: noteKey },
    })
  }
  return ok({ ...notePayload(itemAfter), verified: true }, { libraryVersion: reread.libraryVersion })
}

export interface AddTagsArgs {
  item_keys: string[]
  tags: string[]
}

export async function addTags(client: ZoteroClient, args: AddTagsArgs): Promise<Envelope> {
  const itemKeys = normalizeKeyList(args.item_keys, 'item_keys', 20)
  const tags = normalizeTagList(args.tags, 50)
  if (tags.length === 0) throw new AppError('INVALID_ARGUMENT', 'tags must contain at least one tag.')

  const libraryVersions: number[] = []
  const results = await mapLimit(itemKeys, 4, async (key) => {
    try {
      const { item, res } = await fetchItem(client, key)
      if (res.libraryVersion !== null) libraryVersions.push(res.libraryVersion)
      const current: any[] = Array.isArray(item.data?.tags) ? item.data.tags : []
      const existingNames = new Set(
        current.map((t) => (typeof t === 'string' ? t : String(t?.tag ?? '')).toLowerCase()),
      )
      const toAdd = tags.filter((t) => !existingNames.has(t.toLowerCase()))
      const alreadyPresent = tags.filter((t) => existingNames.has(t.toLowerCase()))
      const version = item.version ?? item.data?.version ?? null

      if (toAdd.length === 0) {
        return {
          item_key: key,
          success: true as const,
          changed: false,
          added: [] as string[],
          already_present: alreadyPresent,
          version,
        }
      }

      const merged = [
        ...current.map((t) =>
          typeof t === 'string'
            ? { tag: t }
            : { ...(typeof t === 'object' && t ? t : {}), tag: String(t?.tag ?? '') },
        ),
        ...toAdd.map((tag) => ({ tag })),
      ]
      const patchRes = await client.request(`/items/${key}`, {
        method: 'PATCH',
        body: { tags: merged },
        headers: { 'If-Unmodified-Since-Version': String(version) },
      })
      if (patchRes.status === 412) {
        throw new AppError('VERSION_CONFLICT', 'Item changed since it was read; tags were not modified.', {
          details: { item_key: key },
        })
      }
      if (patchRes.status === 404) {
        throw new AppError('ITEM_NOT_FOUND', `Item ${key} not found.`, { details: { item_key: key } })
      }
      if (patchRes.status !== 204 && patchRes.status !== 200) throw upstreamFailure(patchRes)
      if (patchRes.libraryVersion !== null) libraryVersions.push(patchRes.libraryVersion)

      const reread = await client.request(`/items/${key}`)
      if (reread.status !== 200) {
        throw new AppError('UPSTREAM_ERROR', 'Updated item could not be re-read for verification.', {
          details: { item_key: key, status: reread.status },
        })
      }
      if (reread.libraryVersion !== null) libraryVersions.push(reread.libraryVersion)
      const afterItem = reread.json<ZoteroItem>()
      const afterNames = new Set(
        (Array.isArray(afterItem.data?.tags) ? afterItem.data.tags : []).map((t: any) =>
          (typeof t === 'string' ? t : String(t?.tag ?? '')).toLowerCase(),
        ),
      )
      const missing = tags.filter((t) => !afterNames.has(t.toLowerCase()))
      if (missing.length > 0) {
        throw new AppError('UPSTREAM_ERROR', 'Verification failed: tags missing after update.', {
          details: { item_key: key, missing },
        })
      }
      return {
        item_key: key,
        success: true as const,
        changed: true,
        added: toAdd,
        already_present: alreadyPresent,
        version: afterItem.version ?? afterItem.data?.version ?? version,
        verified: true,
      }
    } catch (error) {
      return { item_key: key, success: false as const, error: makeErrorPayload(error) }
    }
  })

  return batchEnvelope(results, libraryVersions)
}

export interface UpdateItemArgs {
  item_key: string
  changes: Record<string, unknown>
  expected_version: number
}

export async function updateItem(client: ZoteroClient, args: UpdateItemArgs): Promise<Envelope> {
  const key = requireKey(args.item_key, 'item_key')
  const expectedVersion = requireVersion(args.expected_version, 'expected_version')
  if (!args.changes || typeof args.changes !== 'object' || Array.isArray(args.changes)) {
    throw new AppError('INVALID_ARGUMENT', 'changes must be an object mapping field names to string values.')
  }
  const entries = Object.entries(args.changes)
  if (entries.length === 0) throw new AppError('INVALID_ARGUMENT', 'changes must not be empty.')
  if (entries.length > 50) throw new AppError('INVALID_ARGUMENT', 'changes allows at most 50 fields.')

  const { item } = await fetchItem(client, key)
  const itemType = String(item.data?.itemType ?? '')
  if (itemType === 'note' || itemType === 'attachment' || itemType === 'annotation') {
    throw new AppError('INVALID_ARGUMENT', `update_item does not support item type ${itemType}.`, {
      details: { item_key: key, item_type: itemType },
    })
  }

  const patch: Record<string, string> = {}
  for (const [field, raw] of entries) {
    if (field === 'year') {
      const yearValue = typeof raw === 'number' ? String(raw) : raw
      if (typeof yearValue !== 'string' || !/^\d{4}$/.test(yearValue.trim())) {
        throw new AppError('INVALID_ARGUMENT', 'year must be a 4-digit year string or number.')
      }
      if (Object.prototype.hasOwnProperty.call(args.changes, 'date')) {
        throw new AppError('INVALID_ARGUMENT', 'Provide either date or year, not both.')
      }
      if (!fieldAllowedForItemType(itemType, 'date')) {
        throw new AppError('INVALID_ARGUMENT', `Field date is not valid for item type ${itemType}.`, {
          details: { item_key: key, field, item_type: itemType },
        })
      }
      patch.date = yearValue.trim()
      continue
    }
    if (!EDITABLE_FIELDS.has(field)) {
      throw new AppError(
        'INVALID_ARGUMENT',
        `Field ${field} is not editable via update_item (system or unsupported field).`,
        { details: { item_key: key, field } },
      )
    }
    if (typeof raw !== 'string') {
      throw new AppError('INVALID_ARGUMENT', `Field ${field} must be a string.`, {
        details: { item_key: key, field },
      })
    }
    if (!fieldAllowedForItemType(itemType, field)) {
      throw new AppError('INVALID_ARGUMENT', `Field ${field} is not valid for item type ${itemType}.`, {
        details: { item_key: key, field, item_type: itemType },
      })
    }
    if ((field === 'title' || field === 'date') && raw.trim() === '') {
      throw new AppError('INVALID_ARGUMENT', `Field ${field} must not be empty.`, {
        details: { item_key: key, field },
      })
    }
    patch[field] = field === 'title' || field === 'date' ? raw.trim() : raw
  }

  const res = await client.request(`/items/${key}`, {
    method: 'PATCH',
    body: patch,
    headers: { 'If-Unmodified-Since-Version': String(expectedVersion) },
  })
  if (res.status === 412) {
    throw new AppError(
      'VERSION_CONFLICT',
      'Item has been modified since expected_version; re-read it and confirm with the user before retrying.',
      { details: { item_key: key, expected_version: expectedVersion, upstream: res.text.slice(0, 300) } },
    )
  }
  if (res.status === 404) throw new AppError('ITEM_NOT_FOUND', `Item ${key} not found.`, { details: { item_key: key } })
  if (res.status !== 204 && res.status !== 200) throw upstreamFailure(res)

  const reread = await client.request(`/items/${key}`)
  if (reread.status !== 200) {
    throw new AppError('UPSTREAM_ERROR', 'Updated item could not be re-read for verification.', {
      details: { item_key: key, status: reread.status },
    })
  }
  const itemAfter = reread.json<ZoteroItem>()
  const mismatches: Record<string, { expected: string; actual: string }> = {}
  for (const [field, expected] of Object.entries(patch)) {
    const actual = String(itemAfter.data?.[field] ?? '')
    if (actual !== expected) mismatches[field] = { expected, actual }
  }
  if (Object.keys(mismatches).length > 0) {
    throw new AppError('UPSTREAM_ERROR', 'Verification failed: updated fields did not read back as expected.', {
      details: { item_key: key, mismatches },
    })
  }
  return ok(
    {
      item_key: key,
      updated_fields: Object.keys(patch),
      version: itemAfter.version ?? itemAfter.data?.version ?? null,
      verified: true,
      item: summarizeItem(itemAfter),
    },
    { libraryVersion: reread.libraryVersion },
  )
}

export interface ManageCollectionArgs {
  action: string
  collection_key?: string
  name?: string
  parent_key?: string
  expected_version?: number
}

export async function manageCollection(client: ZoteroClient, args: ManageCollectionArgs): Promise<Envelope> {
  const action = args.action
  if (action !== 'create' && action !== 'rename') {
    throw new AppError('INVALID_ARGUMENT', 'action must be create or rename.')
  }
  if (typeof args.name !== 'string' || args.name.trim() === '') {
    throw new AppError('INVALID_ARGUMENT', 'name must be a non-empty string.')
  }
  const name = args.name.trim()
  if (name.length > 255) throw new AppError('INVALID_ARGUMENT', 'name exceeds maximum length 255.')

  if (action === 'create') {
    const parentKey = optionalKey(args.parent_key, 'parent_key')
    if (parentKey) await fetchCollection(client, parentKey)
    const res = await client.request('/collections', {
      method: 'POST',
      body: [{ name, parentCollection: parentKey ?? false }],
      headers: { 'Zotero-Write-Token': randomWriteToken() },
    })
    const created = parseBatchSuccess(res)
    const reread = await client.request(`/collections/${created.key}`)
    if (reread.status !== 200) {
      throw new AppError('UPSTREAM_ERROR', 'Created collection could not be re-read for verification.', {
        retryable: true,
        details: { collection_key: created.key, status: reread.status },
      })
    }
    const col = reread.json<ZoteroItem>()
    if (String(col.data?.name ?? '') !== name) {
      throw new AppError('UPSTREAM_ERROR', 'Verification failed: collection name mismatch after creation.', {
        details: { collection_key: created.key },
      })
    }
    const actualParent = typeof col.data?.parentCollection === 'string' && col.data.parentCollection
      ? col.data.parentCollection
      : null
    if (actualParent !== (parentKey ?? null)) {
      throw new AppError('UPSTREAM_ERROR', 'Verification failed: collection parent mismatch after creation.', {
        details: { collection_key: created.key },
      })
    }
    return ok(
      {
        action: 'create',
        collection_key: created.key,
        name,
        parent_key: parentKey ?? null,
        version: col.version ?? col.data?.version ?? created.version ?? null,
        verified: true,
      },
      { libraryVersion: reread.libraryVersion },
    )
  }

  // rename
  const collectionKey = requireKey(args.collection_key, 'collection_key')
  const expectedVersion = requireVersion(args.expected_version, 'expected_version')
  const { collection: before } = await fetchCollection(client, collectionKey)
  const res = await client.request(`/collections/${collectionKey}`, {
    method: 'PATCH',
    body: { name },
    headers: { 'If-Unmodified-Since-Version': String(expectedVersion) },
  })
  if (res.status === 412) {
    throw new AppError(
      'VERSION_CONFLICT',
      'Collection has been modified since expected_version; re-read it and confirm with the user before retrying.',
      { details: { collection_key: collectionKey, expected_version: expectedVersion, upstream: res.text.slice(0, 300) } },
    )
  }
  if (res.status === 404) {
    throw new AppError('ITEM_NOT_FOUND', `Collection ${collectionKey} not found.`, {
      details: { collection_key: collectionKey },
    })
  }
  if (res.status !== 204 && res.status !== 200) throw upstreamFailure(res)

  const reread = await client.request(`/collections/${collectionKey}`)
  if (reread.status !== 200) {
    throw new AppError('UPSTREAM_ERROR', 'Renamed collection could not be re-read for verification.', {
      details: { collection_key: collectionKey, status: reread.status },
    })
  }
  const col = reread.json<ZoteroItem>()
  if (String(col.data?.name ?? '') !== name) {
    throw new AppError('UPSTREAM_ERROR', 'Verification failed: collection name mismatch after rename.', {
      details: { collection_key: collectionKey },
    })
  }
  return ok(
    {
      action: 'rename',
      collection_key: collectionKey,
      name,
      previous_name: before.data?.name ?? null,
      parent_key: typeof col.data?.parentCollection === 'string' && col.data.parentCollection ? col.data.parentCollection : null,
      version: col.version ?? col.data?.version ?? null,
      verified: true,
    },
    { libraryVersion: reread.libraryVersion },
  )
}

export interface SetItemCollectionsArgs {
  item_keys: string[]
  collection_keys: string[]
  operation: string
  expected_versions?: Record<string, number>
}

export async function setItemCollections(client: ZoteroClient, args: SetItemCollectionsArgs): Promise<Envelope> {
  const operation = args.operation
  if (operation !== 'add' && operation !== 'remove' && operation !== 'replace') {
    throw new AppError('INVALID_ARGUMENT', 'operation must be add, remove, or replace.')
  }
  const itemKeys = normalizeKeyList(args.item_keys, 'item_keys', 20)
  const collectionKeys = normalizeKeyList(args.collection_keys, 'collection_keys', 100, operation === 'replace')
  if (operation !== 'replace' && collectionKeys.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'collection_keys must contain at least one key for add/remove.')
  }

  const expectedVersions: Record<string, number> = {}
  if (args.expected_versions !== undefined) {
    if (!args.expected_versions || typeof args.expected_versions !== 'object' || Array.isArray(args.expected_versions)) {
      throw new AppError('INVALID_ARGUMENT', 'expected_versions must be an object mapping item keys to versions.')
    }
    for (const [k, v] of Object.entries(args.expected_versions)) {
      expectedVersions[k.toUpperCase()] = requireVersion(v, 'expected_versions')
    }
  }

  if (operation === 'add' || operation === 'replace') {
    const all = await fetchAllCollections(client)
    const existing = new Set(all.items.map(collectionKeyOf))
    const missing = collectionKeys.filter((k) => !existing.has(k))
    if (missing.length > 0) {
      throw new AppError('INVALID_ARGUMENT', 'Some collection_keys do not exist in the library.', {
        details: { missing_collection_keys: missing },
      })
    }
  }

  const libraryVersions: number[] = []
  const results = await mapLimit(itemKeys, 4, async (key) => {
    try {
      const { item, res } = await fetchItem(client, key)
      if (res.libraryVersion !== null) libraryVersions.push(res.libraryVersion)
      if (item.data?.parentItem) {
        throw new AppError('INVALID_ARGUMENT', 'Only top-level items can belong to collections.', {
          details: { item_key: key },
        })
      }
      const current: string[] = Array.isArray(item.data?.collections) ? item.data.collections.map(String) : []
      let target: string[]
      if (operation === 'add') {
        target = [...current, ...collectionKeys.filter((k) => !current.includes(k))]
      } else if (operation === 'remove') {
        target = current.filter((k) => !collectionKeys.includes(k))
      } else {
        target = [...collectionKeys]
      }
      const version = item.version ?? item.data?.version ?? null
      if (setEqual(current, target)) {
        return {
          item_key: key,
          success: true as const,
          changed: false,
          collections: current,
          version,
        }
      }
      const versionToUse = expectedVersions[key] ?? version
      if (typeof versionToUse !== 'number' || !Number.isInteger(versionToUse) || versionToUse < 0) {
        throw new AppError('INVALID_ARGUMENT', 'Could not determine a valid version for the item.')
      }
      const patchRes = await client.request(`/items/${key}`, {
        method: 'PATCH',
        body: { collections: target },
        headers: { 'If-Unmodified-Since-Version': String(versionToUse) },
      })
      if (patchRes.status === 412) {
        throw new AppError('VERSION_CONFLICT', 'Item changed since the specified version; collections were not modified.', {
          details: { item_key: key, expected_version: versionToUse },
        })
      }
      if (patchRes.status === 404) {
        throw new AppError('ITEM_NOT_FOUND', `Item ${key} not found.`, { details: { item_key: key } })
      }
      if (patchRes.status !== 204 && patchRes.status !== 200) throw upstreamFailure(patchRes)
      if (patchRes.libraryVersion !== null) libraryVersions.push(patchRes.libraryVersion)

      const reread = await client.request(`/items/${key}`)
      if (reread.status !== 200) {
        throw new AppError('UPSTREAM_ERROR', 'Updated item could not be re-read for verification.', {
          details: { item_key: key, status: reread.status },
        })
      }
      if (reread.libraryVersion !== null) libraryVersions.push(reread.libraryVersion)
      const afterItem = reread.json<ZoteroItem>()
      const after: string[] = Array.isArray(afterItem.data?.collections)
        ? afterItem.data.collections.map(String)
        : []
      if (!setEqual(after, target)) {
        throw new AppError('UPSTREAM_ERROR', 'Verification failed: collections did not read back as expected.', {
          details: { item_key: key, expected: target, actual: after },
        })
      }
      return {
        item_key: key,
        success: true as const,
        changed: true,
        collections: after,
        version: afterItem.version ?? afterItem.data?.version ?? versionToUse,
        verified: true,
      }
    } catch (error) {
      return { item_key: key, success: false as const, error: makeErrorPayload(error) }
    }
  })

  return batchEnvelope(results, libraryVersions)
}