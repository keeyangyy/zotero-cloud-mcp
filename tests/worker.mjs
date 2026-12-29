import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import assert from 'node:assert/strict'

const ORIGIN = 'https://example.org'
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    scriptPath: 'dist/index.js',
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    kvNamespaces: ['OAUTH_KV'],
    bindings: {
      ORIGIN,
      ALLOWED_GITHUB_USER_ID: '1',
      GITHUB_CLIENT_ID: 'test',
      GITHUB_CLIENT_SECRET: 'test',
      ZOTERO_USER_ID: '1',
      ZOTERO_API_KEY: 'test',
      ZOTERO_BASE_URL: 'https://api.zotero.org',
    },
    outboundService: () => new Response(null, { status: 500 }),
  }),
)

try {
  for (const headers of [{}, { Authorization: 'Bearer invalid' }]) {
    const r = await mf.dispatchFetch(ORIGIN + '/mcp', { headers })
    assert.equal(r.status, 401)
  }
  const meta = await mf.dispatchFetch(ORIGIN + '/.well-known/oauth-authorization-server')
  assert.equal(meta.status, 200)
  const body = await meta.json()
  assert.ok(body.scopes_supported.includes('zotero:library'))
  console.log('Worker OAuth discovery and token rejection passed')
} finally {
  await mf.dispose()
}