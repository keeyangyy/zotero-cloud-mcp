import { AppError } from './errors.ts'

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid base64url')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Opaque cursor bound to a query fingerprint (the filterKey). */
export function encodeCursor(filterKey: string, start: number): string {
  const payload = JSON.stringify({ v: 1, f: filterKey, s: start })
  return bytesToBase64Url(new TextEncoder().encode(payload))
}

export function decodeCursor(cursor: string, expectedFilterKey: string): number {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(cursor)))
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Invalid cursor.')
  }
  const obj = parsed as { v?: unknown; f?: unknown; s?: unknown } | null
  if (
    !obj ||
    obj.v !== 1 ||
    typeof obj.f !== 'string' ||
    typeof obj.s !== 'number' ||
    !Number.isInteger(obj.s) ||
    obj.s < 0
  ) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid cursor.')
  }
  if (obj.f !== expectedFilterKey) {
    throw new AppError('INVALID_ARGUMENT', 'Cursor does not match the query parameters; restart from the first page.')
  }
  return obj.s
}