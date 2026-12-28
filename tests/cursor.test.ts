import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeCursor, decodeCursor } from '../src/cursor.ts'
import { AppError } from '../src/errors.ts'

test('cursor round trip and validation', () => {
  const filter = JSON.stringify({ endpoint: 'search_items', query: 'x' })
  const cursor = encodeCursor(filter, 20)
  assert.equal(typeof cursor, 'string')
  assert.equal(decodeCursor(cursor, filter), 20)
  assert.throws(
    () => decodeCursor(cursor, 'other-filter'),
    (e: unknown) => e instanceof AppError && e.code === 'INVALID_ARGUMENT',
  )
  assert.throws(
    () => decodeCursor('not-a-cursor!!', filter),
    (e: unknown) => e instanceof AppError && e.code === 'INVALID_ARGUMENT',
  )
  assert.throws(
    () => decodeCursor(encodeCursor(filter, -1), filter),
    (e: unknown) => e instanceof AppError && e.code === 'INVALID_ARGUMENT',
  )
})