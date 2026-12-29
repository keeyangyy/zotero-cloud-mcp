import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '../src/errors.ts'
import { parseBatchSuccess, ZoteroClient } from '../src/zotero.ts'
import { makeFetch, mockClient, type MockRequest } from './mock.ts'

test('client sends Zotero headers, url and parses library version', async () => {
  let seen: MockRequest | null = null
  const client = mockClient((req) => {
    seen = req
    return { status: 200, body: { ok: 1 }, headers: { 'Last-Modified-Version': '42' } }
  })
  const res = await client.request('/items/ITEM0001')
  assert.equal(res.status, 200)
  assert.equal(res.libraryVersion, 42)
  assert.equal(seen!.url.pathname, '/users/123/items/ITEM0001')
  assert.equal(seen!.headers.get('Zotero-API-Key'), 'test-key')
  assert.equal(seen!.headers.get('Zotero-API-Version'), '3')
  assert.equal(seen!.headers.get('User-Agent'), 'zotero-cloud-mcp/0.1.0')
})

test('client base URL is configurable', async () => {
  let seen: MockRequest | null = null
  const client = new ZoteroClient({
    apiKey: 'test-key',
    userId: '123',
    baseUrl: 'https://zotero.example/api',
    fetchImpl: makeFetch((req) => {
      seen = req
      return { status: 200, body: { ok: 1 } }
    }),
  })
  await client.request('/items/ITEM0001')
  assert.equal(seen!.url.origin, 'https://zotero.example')
  assert.equal(seen!.url.pathname, '/api/users/123/items/ITEM0001')
})

test('403/401 map to PERMISSION_DENIED', async () => {  const client = mockClient(() => ({ status: 403, text: 'Forbidden' }))
  await assert.rejects(
    () => client.request('/items/ITEM0001'),
    (e: any) => e instanceof AppError && e.code === 'PERMISSION_DENIED',
  )
})

test('GET retries 429 when Retry-After is small', async () => {
  let calls = 0
  const client = mockClient(() => {
    calls++
    return calls === 1
      ? { status: 429, headers: { 'Retry-After': '0' }, text: '' }
      : { status: 200, body: [] }
  })
  const res = await client.request('/items')
  assert.equal(res.status, 200)
  assert.equal(calls, 2)
})

test('GET retries 5xx, writes are never replayed', async () => {
  let calls = 0
  const getClient = mockClient(() => {
    calls++
    return calls < 3 ? { status: 502, text: 'bad gateway' } : { status: 200, body: [] }
  })
  const res = await getClient.request('/items')
  assert.equal(res.status, 200)
  assert.equal(calls, 3)

  let writeCalls = 0
  const writeClient = mockClient(() => {
    writeCalls++
    return { status: 502, text: 'bad gateway' }
  })
  await assert.rejects(
    () => writeClient.request('/items', { method: 'POST', body: [] }),
    (e: any) => e instanceof AppError && e.code === 'UPSTREAM_ERROR' && e.retryable === true,
  )
  assert.equal(writeCalls, 1)
})

test('listPage uses Total-Results and Link rel=next', async () => {
  const client = mockClient((req) => ({
    status: 200,
    body: [{ key: 'A' }, { key: 'B' }],
    headers: {
      'Total-Results': '5',
      'Last-Modified-Version': '7',
      Link: '<https://api.zotero.org/users/123/items?start=2>; rel="next", <https://api.zotero.org/users/123/items>; rel="alternate"',
    },
  }))
  const page = await client.listPage('/items', {}, 0, 2)
  assert.equal(page.total, 5)
  assert.equal(page.hasMore, true)
  assert.equal(page.libraryVersion, 7)
  assert.equal(page.items.length, 2)
})

test('parseBatchSuccess handles success and failures', () => {
  const okRes = {
    status: 200,
    headers: new Headers(),
    text: '',
    libraryVersion: 1,
    json: () => ({ successful: { '0': { key: 'NOTE0001', version: 7 } } }),
  }
  assert.deepEqual(parseBatchSuccess(okRes as any), { key: 'NOTE0001', version: 7 })
  const conflict = {
    status: 200,
    headers: new Headers(),
    text: '',
    libraryVersion: 1,
    json: () => ({ failed: { '0': { code: 412, message: 'conflict' } } }),
  }
  assert.throws(
    () => parseBatchSuccess(conflict as any),
    (e: any) => e instanceof AppError && e.code === 'VERSION_CONFLICT',
  )
})