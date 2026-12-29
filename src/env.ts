import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

export interface Env {
  ORIGIN: string
  ZOTERO_BASE_URL: string
  ZOTERO_USER_ID: string
  ZOTERO_API_KEY: string
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  ALLOWED_GITHUB_USER_ID: string
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: OAuthHelpers
}