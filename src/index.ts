import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { authorize, SCOPE } from './auth.ts'
import { mcpHandler } from './server.ts'
import type { Env } from './env.ts'

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url)
    if (
      url.origin !== env.ORIGIN ||
      !env.ZOTERO_API_KEY ||
      !env.ZOTERO_BASE_URL ||
      !/^\d+$/.test(env.ZOTERO_USER_ID ?? '') ||
      !env.GITHUB_CLIENT_SECRET ||
      !env.GITHUB_CLIENT_ID ||
      !/^\d+$/.test(env.ALLOWED_GITHUB_USER_ID ?? '')
    ) {
      return new Response('Not configured', { status: 503 })
    }
    try {
      const base = new URL(env.ZOTERO_BASE_URL)
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash)
        throw new Error('invalid base url')
    } catch {
      return new Response('Not configured', { status: 503 })
    }
    const provider = new OAuthProvider<Env>({
      apiRoute: '/mcp',
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/oauth/token',
      clientRegistrationEndpoint: '/oauth/register',
      scopesSupported: [SCOPE, 'offline_access'],
      requiredScopes: [SCOPE],
      resourceMetadata: { resource: env.ORIGIN + '/mcp', authorization_servers: [env.ORIGIN] },
      defaultHandler: {
        async fetch(request, bindings) {
          try {
            return await authorize(request, bindings)
          } catch {
            return new Response('Authorization failed', { status: 400 })
          }
        },
      },
      apiHandler: {
        async fetch(request, bindings, context) {
          if (
            new URL(request.url).pathname !== '/mcp' ||
            (context.props as { userId?: string } | undefined)?.userId !== bindings.ALLOWED_GITHUB_USER_ID
          ) {
            return new Response('Forbidden', { status: 403 })
          }
          return mcpHandler(bindings)(request, bindings, context)
        },
      },
    })
    try {
      const res = await provider.fetch(req, env, ctx)
      const headers = new Headers(res.headers)
      headers.set('Cache-Control', 'no-store')
      return new Response(res.body, { status: res.status, headers })
    } catch {
      return new Response('Service unavailable', { status: 503 })
    }
  },
}