import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EDITABLE_FIELDS,
  ITEM_TYPES,
  ZOTERO_SCHEMA_VERSION,
  fieldAllowedForItemType,
  validateItemType,
} from '../src/schema.ts'
import { ITEM_TYPE_FIELDS } from '../src/schema-data.ts'

test('schema data covers the Zotero item types', () => {
  assert.equal(ZOTERO_SCHEMA_VERSION, 42)
  assert.ok(ITEM_TYPES.has('journalArticle'))
  assert.ok(ITEM_TYPES.has('conferencePaper'))
  assert.ok(ITEM_TYPES.has('thesis'))
  assert.ok(ITEM_TYPES.has('book'))
  assert.ok(ITEM_TYPES.has('report'))
  assert.ok(ITEM_TYPES.has('preprint'))
  assert.ok(ITEM_TYPES.has('note'))
  assert.ok(ITEM_TYPES.has('attachment'))
  assert.ok(ITEM_TYPES.has('annotation'))
  assert.equal(validateItemType('journalArticle'), 'journalArticle')
  assert.throws(
    () => validateItemType('notAType'),
    (e: any) => e.code === 'INVALID_ARGUMENT',
  )
})

test('schema field validation is per item type', () => {
  assert.equal(fieldAllowedForItemType('journalArticle', 'DOI'), true)
  assert.equal(fieldAllowedForItemType('journalArticle', 'publicationTitle'), true)
  assert.equal(fieldAllowedForItemType('journalArticle', 'ISBN'), false)
  assert.equal(fieldAllowedForItemType('book', 'ISBN'), true)
  assert.equal(fieldAllowedForItemType('conferencePaper', 'proceedingsTitle'), true)
  assert.equal(fieldAllowedForItemType('thesis', 'university'), true)
})

test('editable whitelist fields exist in schema and exclude system fields', () => {
  const allFields = new Set(Object.values(ITEM_TYPE_FIELDS).flat())
  for (const field of EDITABLE_FIELDS) {
    assert.ok(allFields.has(field), `editable field ${field} is not in the Zotero schema`)
  }
  for (const field of [
    'key',
    'version',
    'itemType',
    'dateAdded',
    'dateModified',
    'tags',
    'collections',
    'relations',
    'creators',
    'parentItem',
    'note',
    'linkMode',
    'contentType',
    'filename',
  ]) {
    assert.equal(EDITABLE_FIELDS.has(field), false, `${field} must not be editable`)
  }
})