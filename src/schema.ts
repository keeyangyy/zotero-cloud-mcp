import { ITEM_TYPE_FIELDS, ZOTERO_SCHEMA_VERSION } from './schema-data.ts'
import { AppError } from './errors.ts'

export { ZOTERO_SCHEMA_VERSION }

export const ITEM_TYPES = new Set(Object.keys(ITEM_TYPE_FIELDS))

export function isValidItemType(itemType: string): boolean {
  return Object.prototype.hasOwnProperty.call(ITEM_TYPE_FIELDS, itemType)
}

export function validateItemType(itemType: string): string {
  if (!isValidItemType(itemType)) {
    throw new AppError('INVALID_ARGUMENT', `Unknown Zotero item_type: ${itemType}`, {
      details: { item_type: itemType, schema_version: ZOTERO_SCHEMA_VERSION },
    })
  }
  return itemType
}

export function fieldsForItemType(itemType: string): string[] {
  return ITEM_TYPE_FIELDS[itemType] ?? []
}

export function fieldAllowedForItemType(itemType: string, field: string): boolean {
  return fieldsForItemType(itemType).includes(field)
}

/**
 * Whitelist of fields accepted by update_item (first version: common bibliographic fields).
 * System fields (key, version, itemType, dateAdded, dateModified, tags, collections, relations,
 * creators, parentItem, note, ...) are intentionally absent and therefore rejected.
 */
export const EDITABLE_FIELDS: ReadonlySet<string> = new Set([
  'title',
  'date',
  'DOI',
  'abstractNote',
  'shortTitle',
  'url',
  'accessDate',
  'language',
  'rights',
  'extra',
  'archive',
  'archiveID',
  'archiveLocation',
  'libraryCatalog',
  'callNumber',
  'publisher',
  'place',
  'publicationTitle',
  'proceedingsTitle',
  'bookTitle',
  'conferenceName',
  'volume',
  'issue',
  'pages',
  'edition',
  'section',
  'partNumber',
  'partTitle',
  'series',
  'seriesTitle',
  'seriesNumber',
  'journalAbbreviation',
  'ISSN',
  'ISBN',
  'citationKey',
  'PMID',
  'PMCID',
  'reportNumber',
  'reportType',
  'institution',
  'university',
  'thesisType',
  'repository',
  'genre',
  'type',
  'number',
  'versionNumber',
])