import { createMcpHandler } from 'agents/mcp/server'
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { toFailure, type Envelope } from './errors.ts'
import { ZoteroClient } from './zotero.ts'
import type { Env } from './env.ts'
import * as tools from './tools.ts'

function toolResult(envelope: Envelope) {
  const text = JSON.stringify(envelope)
  if (envelope.success) {
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent: envelope as unknown as Record<string, unknown>,
    }
  }
  return { isError: true as const, content: [{ type: 'text' as const, text }] }
}

async function call(fn: () => Promise<Envelope>) {
  try {
    return toolResult(await fn())
  } catch (error) {
    return toolResult(toFailure(error))
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const WRITE_ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const WRITE_MODIFY = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }

export function createServer(client: ZoteroClient) {
  const server = new McpServer({ name: 'zotero-cloud-mcp', version: '0.1.0' })

  // ---------------- A. 文献检索 ----------------

  server.registerTool(
    'search_items',
    {
      title: 'Search Zotero items',
      description:
        'Search and filter top-level Zotero items (papers). Keyword search supports qmode titleCreatorYear (default) or everything. ' +
        'Empty query with sort=dateAdded & direction=desc lists recently added items. Use collection_key to filter by collection. ' +
        'Returns title, creators, year, DOI, publication, tags, collections, date_added, abstract and meta.numChildren (num_children). ' +
        'No PDF presence flag is computed (it would require per-item requests).',
      inputSchema: z.object({
        query: z.string().max(1000).optional().describe('Keyword query. Omit or empty to list items.'),
        qmode: z.enum(['titleCreatorYear', 'everything']).optional().describe('Search mode (default titleCreatorYear).'),
        item_type: z.string().optional().describe('Optional Zotero item type filter, e.g. journalArticle, conferencePaper, thesis.'),
        collection_key: z.string().optional().describe('Optional collection key filter.'),
        tag: z.string().optional().describe('Optional exact tag filter.'),
        sort: z.enum(['dateAdded', 'dateModified', 'title', 'creator', 'date']).optional(),
        direction: z.enum(['asc', 'desc']).optional(),
        limit: z.number().int().optional().describe('Default 20, max 100.'),
        cursor: z.string().optional().describe('Opaque pagination cursor from a previous search_items response.'),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.searchItems(client, args)),
  )

  server.registerTool(
    'get_item',
    {
      title: 'Get Zotero item',
      description: 'Read complete metadata for one Zotero item (bibliographic fields, creators, tags, collections, dates, version).',
      inputSchema: z.object({
        item_key: z.string().describe('8-character Zotero item key.'),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.getItemTool(client, args)),
  )

  server.registerTool(
    'list_collections',
    {
      title: 'List Zotero collections',
      description:
        'List Zotero collections with collection_key, name, parent_key, path, num_items, num_collections. ' +
        'recursive defaults to true (whole subtree/tree); set recursive=false for direct children only.',
      inputSchema: z.object({
        parent_key: z.string().optional().describe('Optional parent collection key; lists its descendants.'),
        recursive: z.boolean().optional().describe('Default true.'),
        limit: z.number().int().optional().describe('Default 200, max 500.'),
        cursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.listCollections(client, args)),
  )

  server.registerTool(
    'list_tags',
    {
      title: 'List Zotero tags',
      description: 'List Zotero tags with tag, type and num_items. Optional query searches tags.',
      inputSchema: z.object({
        query: z.string().max(500).optional(),
        limit: z.number().int().optional().describe('Default 200, max 500.'),
        cursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.listTags(client, args)),
  )

  // ---------------- B. 论文阅读 ----------------

  server.registerTool(
    'get_children',
    {
      title: 'Get item children',
      description:
        'List all child items (attachments, notes, annotations) of an item: item_key, item_type, content_type, filename, link_mode, parent_item. ' +
        'Attachment files are not downloadable.',
      inputSchema: z.object({
        item_key: z.string().describe('Parent item key.'),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.getChildren(client, args)),
  )

  server.registerTool(
    'get_fulltext',
    {
      title: 'Read Zotero full-text index',
      description:
        'Read the Zotero full-text index (NOT the PDF file) for an item or attachment. ' +
        'Pass an item_key (parent paper or attachment); the single PDF attachment is auto-selected. ' +
        'If multiple PDF attachments exist, MULTIPLE_ATTACHMENTS is returned with candidates (no silent pick). ' +
        'Supports slicing with offset/max_chars (default 20000, max 30000). ' +
        'No index available returns FULLTEXT_NOT_INDEXED; index_incomplete indicates partial page coverage.',
      inputSchema: z.object({
        item_key: z.string().describe('Parent paper key or attachment key.'),
        attachment_key: z.string().optional().describe('Optional explicit PDF attachment key.'),
        offset: z.number().int().optional().describe('Start character offset (default 0).'),
        max_chars: z.number().int().optional().describe('Max characters to return (default 20000, max 30000).'),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.getFulltext(client, args)),
  )

  server.registerTool(
    'get_notes',
    {
      title: 'Get Zotero notes',
      description:
        'Read notes: either all notes attached to item_key (paginated) or one note by note_key. ' +
        'Returns full HTML note content, key, parent item, version and modified time. Short reader notes are NOT filtered.',
      inputSchema: z.object({
        item_key: z.string().optional().describe('Parent item key; returns its child notes.'),
        note_key: z.string().optional().describe('Specific note key; returns that single note.'),
        limit: z.number().int().optional().describe('Default 20, max 100 (used with item_key).'),
        cursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.getNotes(client, args)),
  )

  server.registerTool(
    'get_annotations',
    {
      title: 'Get PDF annotations',
      description:
        'Read PDF annotations (highlight/underline/note/image/ink) for paper item_key or a specific attachment_key. ' +
        'Annotation parentItem usually points to the PDF attachment, so item lookups resolve attachments first. ' +
        'Returns annotation_key, annotation_type, annotation_text, annotation_comment, annotation_page_label, annotation_position (parsed), parent_item.',
      inputSchema: z.object({
        item_key: z.string().optional().describe('Parent paper key (or attachment key).'),
        attachment_key: z.string().optional().describe('Explicit attachment key.'),
        annotation_type: z.string().optional().describe('Optional filter, e.g. highlight.'),
        limit: z.number().int().optional().describe('Default 100, max 500.'),
        cursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) => call(() => tools.getAnnotations(client, args)),
  )

  // ---------------- C. 文献整理 ----------------

  server.registerTool(
    'create_note',
    {
      title: 'Create Zotero note',
      description:
        'Create a new HTML note (can be called directly). With item_key, attaches the note to that item; omit item_key for a standalone note. ' +
        'Zotero notes have no title field: title is written as an <h1> heading before content. Re-reads to verify.',
      inputSchema: z.object({
        item_key: z.string().optional().describe('Parent item key (omit for a standalone note).'),
        title: z.string().describe('Note title, written as <h1> heading.'),
        content: z.string().describe('Note body content in HTML.'),
        tags: z.array(z.string()).optional(),
      }),
      annotations: WRITE_ADDITIVE,
    },
    (args) => call(() => tools.createNote(client, args)),
  )

  server.registerTool(
    'update_note',
    {
      title: 'Update Zotero note',
      description:
        'Update an existing note using PATCH with If-Unmodified-Since-Version. ' +
        'REQUIREMENT: before calling, show the change preview to the user and get explicit user confirmation. ' +
        'On 412 VERSION_CONFLICT, stop and re-read; never auto-overwrite.',
      inputSchema: z.object({
        note_key: z.string().describe('Note key.'),
        content: z.string().describe('New full HTML note content.'),
        expected_version: z.number().int().describe('Version from the latest get_notes/get_item read.'),
      }),
      annotations: WRITE_MODIFY,
    },
    (args) => call(() => tools.updateNote(client, args)),
  )

  server.registerTool(
    'add_tags',
    {
      title: 'Add tags to items',
      description:
        'Add tags to up to 20 items (add-only; never removes tags; skips duplicates; can be called directly). ' +
        'Uses read-modify-write with If-Unmodified-Since-Version per item and reports per-item success/failure.',
      inputSchema: z.object({
        item_keys: z.array(z.string()).describe('1-20 item keys.'),
        tags: z.array(z.string()).describe('Tag names to add.'),
      }),
      annotations: WRITE_ADDITIVE,
    },
    (args) => call(() => tools.addTags(client, args)),
  )

  server.registerTool(
    'update_item',
    {
      title: 'Update Zotero item metadata',
      description:
        'Update whitelisted bibliographic fields (title, date, year, DOI, abstractNote, publicationTitle, etc.) via PATCH with If-Unmodified-Since-Version. ' +
        'System fields (key, version, itemType, tags, collections, creators, ...) are rejected. ' +
        'REQUIREMENT: before calling, show the field changes to the user and get explicit user confirmation. ' +
        'year is an alias mapped to Zotero date field (4-digit). On 412 stop and re-read; never auto-overwrite.',
      inputSchema: z.object({
        item_key: z.string().describe('Item key.'),
        changes: z.record(z.string(), z.unknown()).describe('Object mapping field names to new string values, e.g. {"title":"...","year":"2024"}.'),
        expected_version: z.number().int().describe('Version from the latest get_item read.'),
      }),
      annotations: WRITE_MODIFY,
    },
    (args) => call(() => tools.updateItem(client, args)),
  )

  server.registerTool(
    'manage_collection',
    {
      title: 'Create or rename Zotero collection',
      description:
        'action=create creates a collection (optionally under parent_key) and can be called directly. ' +
        'action=rename renames an existing collection: REQUIREMENT before calling, show the rename to the user and get explicit user confirmation; ' +
        'uses PATCH with If-Unmodified-Since-Version and expected_version. Deletion is not supported.',
      inputSchema: z.object({
        action: z.enum(['create', 'rename']),
        collection_key: z.string().optional().describe('Required for rename.'),
        name: z.string().describe('Collection name.'),
        parent_key: z.string().optional().describe('Optional parent collection key (create only).'),
        expected_version: z.number().int().optional().describe('Required for rename (version from list_collections/get).'),
      }),
      annotations: WRITE_MODIFY,
    },
    (args) => call(() => tools.manageCollection(client, args)),
  )

  server.registerTool(
    'set_item_collections',
    {
      title: 'Set item collections',
      description:
        'Add, remove, or replace collection membership for up to 20 items. operation=add can be called directly. ' +
        'For operation=remove or replace, REQUIREMENT: get explicit user confirmation first. ' +
        'Each item is read-modify-written with If-Unmodified-Since-Version and reported individually; partial failure is reported as failure.',
      inputSchema: z.object({
        item_keys: z.array(z.string()).describe('1-20 item keys.'),
        collection_keys: z.array(z.string()).describe('Collection keys (empty allowed only for replace).'),
        operation: z.enum(['add', 'remove', 'replace']),
        expected_versions: z.record(z.string(), z.number().int()).optional().describe('Optional map of item_key -> version.'),
      }),
      annotations: WRITE_MODIFY,
    },
    (args) => call(() => tools.setItemCollections(client, args)),
  )

  return server
}

export function mcpHandler(env: Env) {
  return createMcpHandler(
    () =>
      createServer(
        new ZoteroClient({
          apiKey: env.ZOTERO_API_KEY,
          userId: env.ZOTERO_USER_ID,
          baseUrl: env.ZOTERO_BASE_URL,
        }),
      ),
    { route: '/mcp' },
  )
}