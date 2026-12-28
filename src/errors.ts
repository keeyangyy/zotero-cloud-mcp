export type ErrorCode =
  | 'ITEM_NOT_FOUND'
  | 'ATTACHMENT_NOT_FOUND'
  | 'FULLTEXT_NOT_INDEXED'
  | 'MULTIPLE_ATTACHMENTS'
  | 'INVALID_ARGUMENT'
  | 'PERMISSION_DENIED'
  | 'VERSION_CONFLICT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'RESPONSE_TOO_LARGE'

export interface Pagination {
  total_results: number
  has_more: boolean
  next_cursor: string | null
}

export interface SuccessEnvelope<T> {
  success: true
  data: T
  pagination: Pagination | null
  meta: { source: 'zotero'; library_version: number | null }
}

export interface FailureEnvelope {
  success: false
  error: { code: ErrorCode; message: string; retryable: boolean; details: Record<string, unknown> }
}

export type Envelope<T = unknown> = SuccessEnvelope<T> | FailureEnvelope

export interface AppErrorOptions {
  retryable?: boolean
  details?: Record<string, unknown>
  status?: number
}

export class AppError extends Error {
  readonly code: ErrorCode
  readonly retryable: boolean
  readonly details: Record<string, unknown>
  readonly status?: number

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.retryable = options.retryable ?? false
    this.details = options.details ?? {}
    this.status = options.status
  }
}

export function ok<T>(
  data: T,
  options: { pagination?: Pagination | null; libraryVersion?: number | null } = {},
): SuccessEnvelope<T> {
  return {
    success: true,
    data,
    pagination: options.pagination ?? null,
    meta: { source: 'zotero', library_version: options.libraryVersion ?? null },
  }
}

export function fail(error: AppError): FailureEnvelope {
  return {
    success: false,
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      details: error.details,
    },
  }
}

export function toFailure(error: unknown): FailureEnvelope {
  if (error instanceof AppError) return fail(error)
  const message = error instanceof Error ? error.message : 'Unexpected error'
  return fail(new AppError('UPSTREAM_ERROR', message, { retryable: false }))
}