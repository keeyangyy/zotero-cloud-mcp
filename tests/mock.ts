import { ZoteroClient } from '../src/zotero.ts'

export interface MockRequest {
  method: string
  url: URL
  headers: Headers
  body: any
}

export interface MockReply {
  status: number
  body?: unknown
  text?: string
  headers?: Record<string, string>
}

export type Route = (req: MockRequest) => MockReply | Promise<MockReply>

export function makeFetch(route: Route): typeof fetch {
  const fn = async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers ?? {})
    let body: any = undefined
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    const reply = await route({ method: init?.method ?? 'GET', url, headers, body })
    const outHeaders = new Headers(reply.headers ?? {})
    if (reply.body !== undefined && !outHeaders.has('content-type')) {
      outHeaders.set('content-type', 'application/json')
    }
    const text =
      reply.text !== undefined ? reply.text : reply.body !== undefined ? JSON.stringify(reply.body) : ''
    const nullBody = reply.status === 204 || reply.status === 205 || reply.status === 304
    return new Response(nullBody ? null : text, { status: reply.status, headers: outHeaders })
  }
  return fn as unknown as typeof fetch
}

export function mockClient(route: Route): ZoteroClient {
  return new ZoteroClient({
    apiKey: 'test-key',
    userId: '123',
    baseUrl: 'https://api.zotero.org',
    fetchImpl: makeFetch(route),
  })
}

export function zitem(
  key: string,
  data: Record<string, any>,
  opts: { version?: number; meta?: Record<string, any> } = {},
): any {
  const version = opts.version ?? 1
  return {
    key,
    version,
    meta: opts.meta ?? {},
    data: { key, version, itemType: 'journalArticle', ...data },
  }
}

export function attachment(
  key: string,
  parentItem: string,
  filename = `${key}.pdf`,
  contentType = 'application/pdf',
): any {
  return zitem(key, {
    itemType: 'attachment',
    contentType,
    filename,
    linkMode: 'imported_file',
    parentItem,
  })
}

export function pdf(key: string, parentItem: string, filename?: string): any {
  return attachment(key, parentItem, filename)
}