import { AppError } from './errors.ts'

export interface ZoteroItem {
  key: string
  version?: number
  library?: unknown
  links?: unknown
  meta?: Record<string, any>
  data: Record<string, any>
}

export type QueryValue = string | number | boolean | undefined | null

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  query?: Record<string, QueryValue>
  body?: unknown
  headers?: Record<string, string>
}

export interface ZoteroResponse {
  status: number
  headers: Headers
  text: string
  libraryVersion: number | null
  json<T = any>(): T
}

export interface ZoteroClientOptions {
  apiKey: string
  userId: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxResponseChars?: number
}

const DEFAULT_BASE = 'https://api.zotero.org'
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RESPONSE_CHARS = 4_000_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseVersion(value: string | null): number | null {
  if (!value) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Write tokens must be 5-32 characters; 32-char hex is verified against the real API. */
export function randomWriteToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replaceAll('-', '')
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Maps a non-success Zotero response to the unified error codes. */
export function upstreamFailure(res: ZoteroResponse): AppError {
  const bodyPreview = res.text.slice(0, 300)
  if (res.status === 404) {
    return new AppError('ITEM_NOT_FOUND', `Zotero resource not found (${bodyPreview || 'not found'}).`, {
      details: { status: 404 },
    })
  }
  if (res.status === 412) {
    return new AppError(
      'VERSION_CONFLICT',
      'The object has been modified since the specified version; re-read it and retry with the latest version.',
      { details: { status: 412, upstream: bodyPreview } },
    )
  }
  if (res.status === 400 || res.status === 409) {
    return new AppError('INVALID_ARGUMENT', `Zotero API rejected the request: ${bodyPreview || 'bad request'}`, {
      details: { status: res.status },
    })
  }
  return new AppError('UPSTREAM_ERROR', `Unexpected Zotero API response (status ${res.status}): ${bodyPreview}`, {
    retryable: res.status >= 500,
    details: { status: res.status },
  })
}

/** Parses the `successful["0"]` entry of a Zotero batch write response. */
export function parseBatchSuccess(res: ZoteroResponse): { key: string; version: number | null } {
  if (res.status !== 200) throw upstreamFailure(res)
  const body = res.json<any>()
  const entry = body?.successful?.['0']
  if (entry && typeof entry.key === 'string') {
    return {
      key: entry.key,
      version: typeof entry.version === 'number' ? entry.version : (entry.data?.version ?? null),
    }
  }
  const failed = body?.failed?.['0']
  const message = typeof failed?.message === 'string' ? failed.message : 'Zotero API rejected the write request.'
  const code = failed?.code
  if (code === 412) {
    throw new AppError('VERSION_CONFLICT', message, { details: { upstream_code: code } })
  }
  if (code === 400 || code === 409) {
    throw new AppError('INVALID_ARGUMENT', message, { details: { upstream_code: code } })
  }
  throw new AppError('UPSTREAM_ERROR', message, { retryable: true, details: { failed: failed ?? null } })
}

export interface ListPage<T> {
  items: T[]
  total: number
  hasMore: boolean
  libraryVersion: number | null
}

export class ZoteroClient {
  readonly userId: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly maxResponseChars: number

  constructor(options: ZoteroClientOptions) {
    this.apiKey = options.apiKey
    this.userId = options.userId
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxResponseChars = options.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS
  }

  async request(path: string, options: RequestOptions = {}): Promise<ZoteroResponse> {
    const method = options.method ?? 'GET'
    const url = new URL(`${this.baseUrl}/users/${this.userId}${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === null || value === '') continue
      url.searchParams.set(key, String(value))
    }
    const headers = new Headers({
      'Zotero-API-Version': '3',
      'Zotero-API-Key': this.apiKey,
      'Accept': 'application/json',
      'User-Agent': 'zotero-cloud-mcp/0.1.0',
      ...(options.headers ?? {}),
    })
    let body: string | undefined
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(options.body)
    }

    // Only safe (GET) requests are retried; writes must never be replayed blindly.
    const canRetry = method === 'GET'
    const maxAttempts = canRetry ? 3 : 1
    let lastError: AppError | null = null

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        })
        const text = await res.text()
        if (text.length > this.maxResponseChars) {
          throw new AppError('RESPONSE_TOO_LARGE', 'Zotero API response exceeded the size limit.', {
            details: { status: res.status, chars: text.length },
          })
        }
        const libraryVersion = parseVersion(res.headers.get('Last-Modified-Version'))

        if (res.status === 401 || res.status === 403) {
          throw new AppError(
            'PERMISSION_DENIED',
            `Zotero API denied access (status ${res.status}). Check the API key permissions.`,
            { details: { status: res.status } },
          )
        }
        if (res.status === 429) {
          const retryAfter = res.headers.get('Retry-After')
          const seconds = retryAfter !== null && retryAfter.trim() !== '' ? Number(retryAfter) : null
          if (
            canRetry &&
            attempt < maxAttempts &&
            seconds !== null &&
            Number.isFinite(seconds) &&
            seconds >= 0 &&
            seconds <= 3
          ) {
            await sleep(seconds * 1000)
            continue
          }
          throw new AppError('RATE_LIMITED', 'Zotero API rate limit exceeded. Wait before retrying.', {
            retryable: true,
            details: { status: 429, retry_after: retryAfter },
          })
        }
        if (res.status >= 500) {
          const err = new AppError('UPSTREAM_ERROR', `Zotero API upstream error (status ${res.status}).`, {
            retryable: true,
            details: { status: res.status },
          })
          if (canRetry && attempt < maxAttempts) {
            await sleep(300 * attempt)
            continue
          }
          throw err
        }
        return {
          status: res.status,
          headers: res.headers,
          text,
          libraryVersion,
          json: <T = any>() => (text ? (JSON.parse(text) as T) : (undefined as T)),
        }
      } catch (err) {
        if (err instanceof AppError) throw err
        lastError = new AppError('UPSTREAM_ERROR', 'Zotero API request failed (network or timeout).', {
          retryable: true,
        })
        if (canRetry && attempt < maxAttempts) {
          await sleep(300 * attempt)
          continue
        }
        throw lastError
      }
    }
    throw lastError ?? new AppError('UPSTREAM_ERROR', 'Zotero API request failed.', { retryable: true })
  }

  async getJson<T = any>(
    path: string,
    options: Omit<RequestOptions, 'method' | 'body'> = {},
  ): Promise<{ json: T; libraryVersion: number | null; res: ZoteroResponse }> {
    const res = await this.request(path, { ...options, method: 'GET' })
    if (res.status < 200 || res.status >= 300) throw upstreamFailure(res)
    return { json: res.json<T>(), libraryVersion: res.libraryVersion, res }
  }

  async listPage<T = ZoteroItem>(
    path: string,
    query: Record<string, QueryValue>,
    start: number,
    limit: number,
  ): Promise<ListPage<T>> {
    const res = await this.request(path, { method: 'GET', query: { ...query, start, limit } })
    if (res.status < 200 || res.status >= 300) throw upstreamFailure(res)
    const items = res.json<T[]>()
    if (!Array.isArray(items)) {
      throw new AppError('UPSTREAM_ERROR', 'Unexpected Zotero list response shape (expected an array).')
    }
    const totalHeader = res.headers.get('Total-Results')
    const totalParsed = totalHeader !== null ? Number(totalHeader) : Number.NaN
    const total = Number.isFinite(totalParsed) ? totalParsed : start + items.length
    const link = res.headers.get('Link') ?? ''
    const hasMore = /rel="next"/.test(link) || (items.length > 0 && start + items.length < total)
    return {
      items,
      total,
      hasMore: hasMore && items.length > 0,
      libraryVersion: res.libraryVersion,
    }
  }

  async fetchAllPages<T = ZoteroItem>(
    path: string,
    query: Record<string, QueryValue> = {},
    maxItems = 2000,
    pageSize = 100,
  ): Promise<{ items: T[]; libraryVersion: number | null }> {
    let start = 0
    const all: T[] = []
    let libraryVersion: number | null = null
    while (true) {
      const page = await this.listPage<T>(path, query, start, pageSize)
      libraryVersion = page.libraryVersion ?? libraryVersion
      all.push(...page.items)
      if (!page.hasMore) break
      start += page.items.length
      if (all.length >= maxItems) {
        throw new AppError('RESPONSE_TOO_LARGE', `Too many entries to enumerate (limit ${maxItems}).`, {
          details: { path },
        })
      }
    }
    return { items: all, libraryVersion }
  }
}