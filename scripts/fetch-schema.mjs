// Regenerates src/schema-data.ts from the official Zotero schema JSON.
// Usage: npm run schema
import fs from 'node:fs/promises'

const url = 'https://api.zotero.org/schema'
const res = await fetch(url, { headers: { Accept: 'application/json' } })
if (!res.ok) throw new Error(`Failed to fetch Zotero schema: ${res.status}`)
const schema = await res.json()
if (!Number.isInteger(schema.version) || !Array.isArray(schema.itemTypes)) {
  throw new Error('Unexpected Zotero schema shape')
}
const itemTypes = schema.itemTypes.map((t) => ({
  itemType: t.itemType,
  fields: (t.fields ?? []).map((f) => f.field),
}))

const lines = []
lines.push(`// Generated from ${url} (Zotero schema version ${schema.version}); do not edit by hand.`)
lines.push('// Regenerate with: npm run schema')
lines.push(`export const ZOTERO_SCHEMA_VERSION = ${schema.version}`)
lines.push('')
lines.push('export const ITEM_TYPE_FIELDS: Record<string, string[]> = {')
for (const t of itemTypes) {
  lines.push(`  ${JSON.stringify(t.itemType)}: ${JSON.stringify(t.fields)},`)
}
lines.push('}')
lines.push('')

const out = new URL('../src/schema-data.ts', import.meta.url)
await fs.mkdir(new URL('../src/', import.meta.url), { recursive: true })
await fs.writeFile(out, lines.join('\n'), 'utf8')
console.log(`Wrote src/schema-data.ts (schema version ${schema.version}, ${itemTypes.length} item types)`)