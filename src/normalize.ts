export interface ZoteroItem {
  key: string
  version?: number
  meta?: Record<string, any>
  data: Record<string, any>
}

export function extractYear(date?: string, parsedDate?: string): string {
  for (const candidate of [parsedDate, date]) {
    if (!candidate) continue
    const match = /\b(1[5-9]\d{2}|2\d{3})\b/.exec(String(candidate))
    if (match) return match[1]
  }
  return ''
}

export function creatorName(c: Record<string, any>): string {
  if (typeof c.name === 'string' && c.name.length > 0) return c.name
  return [c.firstName, c.lastName]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
}

export function summarizeCreators(creators: unknown): Array<{ creator_type: string; name: string }> {
  if (!Array.isArray(creators)) return []
  return creators.map((c) => ({
    creator_type: typeof c?.creatorType === 'string' ? c.creatorType : '',
    name: creatorName(c ?? {}),
  }))
}

export function tagNames(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  return tags
    .map((t) => (typeof t === 'string' ? t : typeof t?.tag === 'string' ? t.tag : ''))
    .filter((t) => t.length > 0)
}

export function publicationOf(d: Record<string, any>): string {
  return (
    d.publicationTitle ||
    d.proceedingsTitle ||
    d.bookTitle ||
    d.university ||
    d.institution ||
    d.repository ||
    d.publisher ||
    ''
  )
}

export function summarizeItem(item: ZoteroItem): Record<string, unknown> {
  const d = item.data ?? {}
  return {
    item_key: item.key ?? d.key,
    item_type: d.itemType ?? null,
    title: d.title ?? '',
    creators: summarizeCreators(d.creators),
    year: extractYear(d.date, item.meta?.parsedDate),
    date: d.date ?? '',
    DOI: d.DOI ?? '',
    publication: publicationOf(d),
    abstract: d.abstractNote ?? '',
    tags: tagNames(d.tags),
    collections: Array.isArray(d.collections) ? d.collections : [],
    date_added: d.dateAdded ?? null,
    date_modified: d.dateModified ?? null,
    version: item.version ?? d.version ?? null,
    num_children: typeof item.meta?.numChildren === 'number' ? item.meta.numChildren : null,
    url: d.url ?? '',
  }
}

export function detailItem(item: ZoteroItem): Record<string, unknown> {
  return {
    ...summarizeItem(item),
    short_title: item.data?.shortTitle ?? '',
    language: item.data?.language ?? '',
    extra: item.data?.extra ?? '',
    item_data: item.data ?? {},
    item_meta: item.meta ?? {},
  }
}

export function notePayload(item: ZoteroItem): Record<string, unknown> {
  const d = item.data ?? {}
  return {
    note_key: item.key ?? d.key,
    parent_item: d.parentItem ?? null,
    note: d.note ?? '',
    version: item.version ?? d.version ?? null,
    date_added: d.dateAdded ?? null,
    date_modified: d.dateModified ?? null,
    tags: tagNames(d.tags),
  }
}

export function parseJsonOrString(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}