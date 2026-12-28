import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../src/tools.ts'
import { toFailure, type Envelope } from '../src/errors.ts'
import { mockClient, zitem, attachment, pdf, type MockRequest } from './mock.ts'

async function run(fn: () => Promise<Envelope>): Promise<Envelope> {
  try {
    return await fn()
  } catch (error) {
    return toFailure(error)
  }
}
function dataOf(env: Envelope): any {
  assert.equal(env.success, true, JSON.stringify(env))
  return (env as any).data
}
function errorOf(env: Envelope): any {
  assert.equal(env.success, false, JSON.stringify(env))
  return (env as any).error
}

// ---------------------------------------------------------------------------
// search_items
// ---------------------------------------------------------------------------

test('search_items: query params, item mapping, pagination and cursor binding', async () => {
  const calls: MockRequest[] = []
  const client = mockClient((req) => {
    calls.push(req)
    const start = Number(req.url.searchParams.get('start') ?? '0')
    const body =
      start === 0
        ? [
            zitem(
              'ITEM0001',
              {
                title: 'MZM bias control paper',
                creators: [{ creatorType: 'author', firstName: 'Ada', lastName: 'Lovelace' }],
                date: '2022-01-17',
                DOI: '10.1/x',
                publicationTitle: 'Optics Express',
                abstractNote: 'Abstract text',
                tags: [{ tag: 'Bias control' }],
                collections: ['COLL0001'],
                dateAdded: '2022-01-18T00:00:00Z',
                dateModified: '2022-01-19T00:00:00Z',
              },
              { version: 7, meta: { numChildren: 3, parsedDate: '2022' } },
            ),
            zitem('ITEM0002', { title: 'Second' }),
          ]
        : [zitem('ITEM0003', { title: 'Third' })]
    return {
      status: 200,
      body,
      headers: {
        'Total-Results': '3',
        'Last-Modified-Version': '37484',
        Link:
          start === 0
            ? '<https://api.zotero.org/users/123/items/top?start=2>; rel="next"'
            : '<https://www.zotero.org/users/123/items>; rel="alternate"',
      },
    }
  })

  const env1 = await run(() => T.searchItems(client, { query: 'MZM', qmode: 'everything', limit: 2 }))
  const d1 = dataOf(env1)
  assert.equal(d1.items.length, 2)
  const first = d1.items[0]
  assert.equal(first.item_key, 'ITEM0001')
  assert.equal(first.year, '2022')
  assert.equal(first.DOI, '10.1/x')
  assert.equal(first.publication, 'Optics Express')
  assert.equal(first.abstract, 'Abstract text')
  assert.deepEqual(first.tags, ['Bias control'])
  assert.deepEqual(first.collections, ['COLL0001'])
  assert.equal(first.num_children, 3)
  assert.equal(first.creators[0].name, 'Ada Lovelace')
  assert.equal(first.creators[0].creator_type, 'author')
  assert.equal((env1 as any).pagination.total_results, 3)
  assert.equal((env1 as any).pagination.has_more, true)
  assert.equal((env1 as any).meta.library_version, 37484)
  const q1 = calls[0].url.searchParams
  assert.equal(calls[0].url.pathname, '/users/123/items/top')
  assert.equal(q1.get('q'), 'MZM')
  assert.equal(q1.get('qmode'), 'everything')
  assert.equal(q1.get('sort'), 'dateAdded')
  assert.equal(q1.get('direction'), 'desc')
  assert.equal(q1.get('limit'), '2')
  assert.equal(q1.get('start'), '0')

  const cursor = (env1 as any).pagination.next_cursor
  assert.ok(cursor)
  const env2 = await run(() => T.searchItems(client, { query: 'MZM', qmode: 'everything', limit: 2, cursor }))
  assert.equal(dataOf(env2).items[0].item_key, 'ITEM0003')
  assert.equal(calls[1].url.searchParams.get('start'), '2')
  assert.equal((env2 as any).pagination.has_more, false)
  assert.equal((env2 as any).pagination.next_cursor, null)

  // cursor is bound to the query
  const bad = await run(() => T.searchItems(client, { query: 'other', qmode: 'everything', limit: 2, cursor }))
  assert.equal(errorOf(bad).code, 'INVALID_ARGUMENT')

  const badType = await run(() => T.searchItems(client, { item_type: 'notAType' }))
  assert.equal(errorOf(badType).code, 'INVALID_ARGUMENT')
})

test('search_items: collection endpoint, filters, and 404 mapping', async () => {
  const paths: string[] = []
  const client = mockClient((req) => {
    paths.push(req.url.pathname + '?' + req.url.searchParams.toString())
    if (req.url.pathname.includes('MISS0001')) return { status: 404, text: 'Collection not found' }
    return { status: 200, body: [], headers: { 'Total-Results': '0' } }
  })
  const env = await run(() =>
    T.searchItems(client, { collection_key: 'COLL0001', tag: 'Bias control', item_type: 'journalArticle' }),
  )
  dataOf(env)
  assert.ok(paths[0].startsWith('/users/123/collections/COLL0001/items/top?'))
  assert.ok(paths[0].includes('itemType=journalArticle'))
  assert.ok(paths[0].includes('tag=Bias+control'))
  const miss = await run(() => T.searchItems(client, { collection_key: 'MISS0001' }))
  assert.equal(errorOf(miss).code, 'ITEM_NOT_FOUND')
})

// ---------------------------------------------------------------------------
// get_item
// ---------------------------------------------------------------------------

test('get_item: detail payload and 404', async () => {
  const client = mockClient((req) => {
    if (req.url.pathname.endsWith('/ITEM0001')) {
      return {
        status: 200,
        body: zitem(
          'ITEM0001',
          { title: 'Paper', abstractNote: 'Abs', date: '2023', extra: 'foo' },
          { meta: { parsedDate: '2023', numChildren: 1 } },
        ),
        headers: { 'Last-Modified-Version': '9' },
      }
    }
    return { status: 404, text: 'Item does not exist' }
  })
  const env = await run(() => T.getItemTool(client, { item_key: 'ITEM0001' }))
  const d = dataOf(env)
  assert.equal(d.title, 'Paper')
  assert.equal(d.abstract, 'Abs')
  assert.equal(d.year, '2023')
  assert.equal(d.item_data.extra, 'foo')
  assert.equal((env as any).meta.library_version, 9)

  const miss = await run(() => T.getItemTool(client, { item_key: 'ITEM0002' }))
  assert.equal(errorOf(miss).code, 'ITEM_NOT_FOUND')
  const bad = await run(() => T.getItemTool(client, { item_key: 'bad!' }))
  assert.equal(errorOf(bad).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// list_collections
// ---------------------------------------------------------------------------

test('list_collections: paths, recursion, parent filter and unknown parent', async () => {
  const cols = [
    zitem('TOPCOL01', { itemType: 'collection', name: 'Root', parentCollection: false }, { meta: { numItems: 2, numCollections: 1 } }),
    zitem('CHILD001', { itemType: 'collection', name: 'Child', parentCollection: 'TOPCOL01' }, { meta: { numItems: 1, numCollections: 1 } }),
    zitem('GRAND001', { itemType: 'collection', name: 'Grand', parentCollection: 'CHILD001' }, { meta: { numItems: 0, numCollections: 0 } }),
    zitem('OTHER001', { itemType: 'collection', name: 'Other', parentCollection: false }, { meta: { numItems: 0, numCollections: 0 } }),
    zitem('DELCOL01', { itemType: 'collection', name: 'Deleted', parentCollection: false, deleted: true }, { meta: { numItems: 0, numCollections: 0 } }),
  ]
  const client = mockClient((req) => {
    assert.equal(req.url.pathname, '/users/123/collections')
    return { status: 200, body: cols, headers: { 'Total-Results': String(cols.length), 'Last-Modified-Version': '77' } }
  })

  const all = await run(() => T.listCollections(client, {}))
  const dAll = dataOf(all)
  assert.equal(dAll.collections.length, 4)
  assert.equal((all as any).pagination.total_results, 4)
  assert.equal(dAll.collections.some((c: any) => c.collection_key === 'DELCOL01'), false)
  assert.equal((all as any).meta.library_version, 77)
  const byKey = Object.fromEntries(dAll.collections.map((c: any) => [c.collection_key, c]))
  assert.equal(byKey.TOPCOL01.path, 'Root')
  assert.equal(byKey.TOPCOL01.parent_key, null)
  assert.equal(byKey.TOPCOL01.num_items, 2)
  assert.equal(byKey.TOPCOL01.num_collections, 1)
  assert.equal(byKey.TOPCOL01.version, 1)
  assert.equal(byKey.GRAND001.path, 'Root / Child / Grand')

  const direct = await run(() => T.listCollections(client, { parent_key: 'TOPCOL01', recursive: false }))
  assert.deepEqual(dataOf(direct).collections.map((c: any) => c.collection_key), ['CHILD001'])
  const deep = await run(() => T.listCollections(client, { parent_key: 'TOPCOL01', recursive: true }))
  const deepKeys = dataOf(deep).collections.map((c: any) => c.collection_key).sort()
  assert.deepEqual(deepKeys, ['CHILD001', 'GRAND001'])

  const missing = await run(() => T.listCollections(client, { parent_key: 'NOPE0001' }))
  assert.equal(errorOf(missing).code, 'ITEM_NOT_FOUND')
})

// ---------------------------------------------------------------------------
// list_tags
// ---------------------------------------------------------------------------

test('list_tags: mapping and query param', async () => {
  let seen: URL | null = null
  const client = mockClient((req) => {
    seen = req.url
    return {
      status: 200,
      body: [{ tag: 'Bias control', meta: { type: 1, numItems: 3 } }],
      headers: { 'Total-Results': '1' },
    }
  })
  const env = await run(() => T.listTags(client, { query: 'Bias' }))
  const d = dataOf(env)
  assert.deepEqual(d.tags, [{ tag: 'Bias control', type: 1, num_items: 3 }])
  assert.equal(seen!.pathname, '/users/123/items/tags')
  assert.equal(seen!.searchParams.get('q'), 'Bias')
  assert.equal((env as any).pagination.total_results, 1)
})

// ---------------------------------------------------------------------------
// get_children
// ---------------------------------------------------------------------------

test('get_children: maps attachments and notes', async () => {
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/items/PARENT01') return { status: 200, body: zitem('PARENT01', {}) }
    if (p === '/users/123/items/PARENT01/children') {
      return {
        status: 200,
        body: [
          attachment('ATTACH01', 'PARENT01', 'paper.pdf'),
          zitem('NOTE0001', { itemType: 'note', parentItem: 'PARENT01', note: '<p>hi</p>' }),
        ],
        headers: { 'Total-Results': '2' },
      }
    }
    return { status: 404, text: 'Item does not exist' }
  })
  const env = await run(() => T.getChildren(client, { item_key: 'PARENT01' }))
  const ch = dataOf(env).children
  assert.equal(ch.length, 2)
  assert.deepEqual(ch[0], {
    item_key: 'ATTACH01',
    item_type: 'attachment',
    content_type: 'application/pdf',
    filename: 'paper.pdf',
    link_mode: 'imported_file',
    parent_item: 'PARENT01',
  })
  assert.equal(ch[1].item_type, 'note')
})

// ---------------------------------------------------------------------------
// get_fulltext
// ---------------------------------------------------------------------------

test('get_fulltext: auto-select single PDF, slicing and incomplete index flag', async () => {
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/items/PARENT01')
      return { status: 200, body: zitem('PARENT01', {}), headers: { 'Last-Modified-Version': '100' } }
    if (p === '/users/123/items/PARENT01/children')
      return { status: 200, body: [pdf('ATTACH01', 'PARENT01'), zitem('NOTE0001', { itemType: 'note', parentItem: 'PARENT01' })], headers: { 'Total-Results': '2' } }
    if (p === '/users/123/items/ATTACH01/fulltext')
      return { status: 200, body: { content: '0123456789', indexedPages: 2, totalPages: 5 } }
    return { status: 404, text: 'Not found' }
  })
  const e1 = await run(() => T.getFulltext(client, { item_key: 'PARENT01', offset: 2, max_chars: 4 }))
  const d1 = dataOf(e1)
  assert.equal(d1.attachment_key, 'ATTACH01')
  assert.equal(d1.content, '2345')
  assert.equal(d1.total_chars, 10)
  assert.equal(d1.offset, 2)
  assert.equal(d1.returned_chars, 4)
  assert.equal(d1.has_more, true)
  assert.equal(d1.next_offset, 6)
  assert.equal(d1.indexed_pages, 2)
  assert.equal(d1.total_pages, 5)
  assert.equal(d1.index_incomplete, true)
  assert.ok(d1.index_note)

  const e2 = await run(() => T.getFulltext(client, { item_key: 'PARENT01', offset: 6, max_chars: 100 }))
  const d2 = dataOf(e2)
  assert.equal(d2.content, '6789')
  assert.equal(d2.has_more, false)
  assert.equal(d2.next_offset, null)
})

test('get_fulltext: multiple PDFs, no PDF, not indexed and explicit attachment', async () => {
  const routeWithChildren = (children: any[], fulltextReply?: any) =>
    mockClient((req) => {
      const p = req.url.pathname
      if (p === '/users/123/items/PARENT01') return { status: 200, body: zitem('PARENT01', {}) }
      if (p === '/users/123/items/PARENT01/children')
        return { status: 200, body: children, headers: { 'Total-Results': String(children.length) } }
      if (p === '/users/123/items/ATTACH01') return { status: 200, body: pdf('ATTACH01', 'PARENT01') }
      if (p === '/users/123/items/ATTACH01/fulltext') return fulltextReply ?? { status: 404, text: 'Not found' }
      return { status: 404, text: 'Item does not exist' }
    })

  const multi = routeWithChildren([pdf('ATTACH01', 'PARENT01'), pdf('ATTACH02', 'PARENT01', 'b.pdf')])
  const eMulti = await run(() => T.getFulltext(multi, { item_key: 'PARENT01' }))
  assert.equal(errorOf(eMulti).code, 'MULTIPLE_ATTACHMENTS')
  assert.equal(errorOf(eMulti).details.candidates.length, 2)

  const none = routeWithChildren([attachment('ATTACH01', 'PARENT01', 'a.caj', 'application/caj')])
  const eNone = await run(() => T.getFulltext(none, { item_key: 'PARENT01' }))
  assert.equal(errorOf(eNone).code, 'ATTACHMENT_NOT_FOUND')

  const notIndexed = routeWithChildren([pdf('ATTACH01', 'PARENT01')], { status: 404, text: 'Not found' })
  const eNot = await run(() => T.getFulltext(notIndexed, { item_key: 'PARENT01' }))
  assert.equal(errorOf(eNot).code, 'FULLTEXT_NOT_INDEXED')

  const explicit = routeWithChildren([], { status: 200, body: { content: 'abc', indexedPages: 1, totalPages: 1 } })
  const eExplicit = await run(() => T.getFulltext(explicit, { item_key: 'PARENT01', attachment_key: 'ATTACH01' }))
  assert.equal(dataOf(eExplicit).content, 'abc')
  assert.equal(dataOf(eExplicit).index_incomplete, false)
})

// ---------------------------------------------------------------------------
// get_notes
// ---------------------------------------------------------------------------

test('get_notes: single note, parent notes with pagination and short-note inclusion', async () => {
  const note1 = zitem(
    'NOTE0001',
    { itemType: 'note', parentItem: 'PARENT01', note: '<p>long note</p>', dateAdded: '2024-01-01T00:00:00Z', dateModified: '2024-01-02T00:00:00Z' },
    { version: 5 },
  )
  const note2 = zitem(
    'NOTE0002',
    { itemType: 'note', parentItem: 'PARENT01', note: 'short', dateModified: '2024-02-02T00:00:00Z' },
    { version: 6 },
  )
  const att = attachment('ATTACH01', 'PARENT01')
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/items/NOTE0001') return { status: 200, body: note1 }
    if (p === '/users/123/items/ATTACH01') return { status: 200, body: att }
    if (p === '/users/123/items/PARENT01') return { status: 200, body: zitem('PARENT01', {}) }
    if (p === '/users/123/items/PARENT01/children')
      return { status: 200, body: [note1, note2, att], headers: { 'Total-Results': '3' } }
    return { status: 404, text: 'Item does not exist' }
  })

  const single = await run(() => T.getNotes(client, { note_key: 'NOTE0001' }))
  const ds = dataOf(single)
  assert.equal(ds.note_key, 'NOTE0001')
  assert.equal(ds.parent_item, 'PARENT01')
  assert.equal(ds.note, '<p>long note</p>')
  assert.equal(ds.version, 5)
  assert.equal(ds.date_modified, '2024-01-02T00:00:00Z')

  const wrong = await run(() => T.getNotes(client, { note_key: 'ATTACH01' }))
  assert.equal(errorOf(wrong).code, 'INVALID_ARGUMENT')

  const page1 = await run(() => T.getNotes(client, { item_key: 'PARENT01', limit: 1 }))
  const d1 = dataOf(page1)
  assert.equal(d1.notes.length, 1)
  assert.equal((page1 as any).pagination.total_results, 2)
  assert.equal((page1 as any).pagination.has_more, true)
  const cursor = (page1 as any).pagination.next_cursor
  const page2 = await run(() => T.getNotes(client, { item_key: 'PARENT01', limit: 1, cursor }))
  assert.equal(dataOf(page2).notes[0].note_key, 'NOTE0002')
  assert.equal(dataOf(page2).notes[0].note, 'short')
  assert.equal((page2 as any).pagination.has_more, false)

  const neither = await run(() => T.getNotes(client, {}))
  assert.equal(errorOf(neither).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// get_annotations
// ---------------------------------------------------------------------------

test('get_annotations: resolves attachments, filters type and parses position', async () => {
  const ann1 = zitem(
    'ANNOT001',
    { itemType: 'annotation', parentItem: 'ATTACH01', annotationType: 'highlight', annotationText: 'text1', annotationComment: 'c1', annotationPageLabel: '1', annotationPosition: '{"pageIndex":0,"rects":[]}', annotationSortIndex: '00001|000001|00000' },
    { version: 1 },
  )
  const ann2 = zitem(
    'ANNOT002',
    { itemType: 'annotation', parentItem: 'ATTACH01', annotationType: 'image', annotationText: null, annotationComment: '', annotationPageLabel: '2', annotationPosition: '{"pageIndex":1,"rects":[]}', annotationSortIndex: '00002|000001|00000' },
    { version: 2 },
  )
  const ann3 = zitem(
    'ANNOT003',
    { itemType: 'annotation', parentItem: 'ATTACH02', annotationType: 'underline', annotationText: 'u', annotationComment: '', annotationPageLabel: '3', annotationPosition: '{"pageIndex":2,"rects":[]}', annotationSortIndex: '00003|000001|00000' },
    { version: 3 },
  )
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/items/PARENT01') return { status: 200, body: zitem('PARENT01', {}) }
    if (p === '/users/123/items/PARENT01/children')
      return { status: 200, body: [attachment('ATTACH01', 'PARENT01'), attachment('ATTACH02', 'PARENT01'), zitem('NOTE0001', { itemType: 'note', parentItem: 'PARENT01' })], headers: { 'Total-Results': '3' } }
    if (p === '/users/123/items/ATTACH01/children') return { status: 200, body: [ann1, ann2], headers: { 'Total-Results': '2' } }
    if (p === '/users/123/items/ATTACH02/children') return { status: 200, body: [ann3], headers: { 'Total-Results': '1' } }
    if (p === '/users/123/items/ATTACH01') return { status: 200, body: attachment('ATTACH01', 'PARENT01') }
    if (p === '/users/123/items/ATTACH02') return { status: 200, body: attachment('ATTACH02', 'PARENT01') }
    return { status: 404, text: 'Item does not exist' }
  })

  const all = await run(() => T.getAnnotations(client, { item_key: 'PARENT01' }))
  const dAll = dataOf(all)
  assert.deepEqual(dAll.annotations.map((a: any) => a.annotation_key), ['ANNOT001', 'ANNOT002', 'ANNOT003'])
  assert.deepEqual(dAll.annotations[0].annotation_position, { pageIndex: 0, rects: [] })
  assert.equal(dAll.annotations[0].parent_item, 'ATTACH01')
  assert.equal((all as any).pagination.total_results, 3)

  const highlights = await run(() => T.getAnnotations(client, { item_key: 'PARENT01', annotation_type: 'highlight' }))
  assert.deepEqual(dataOf(highlights).annotations.map((a: any) => a.annotation_key), ['ANNOT001'])

  const byAtt = await run(() => T.getAnnotations(client, { attachment_key: 'ATTACH02' }))
  assert.deepEqual(dataOf(byAtt).annotations.map((a: any) => a.annotation_key), ['ANNOT003'])

  const paged = await run(() => T.getAnnotations(client, { item_key: 'PARENT01', limit: 1 }))
  assert.equal((paged as any).pagination.has_more, true)
  const next = await run(() =>
    T.getAnnotations(client, { item_key: 'PARENT01', limit: 1, cursor: (paged as any).pagination.next_cursor }),
  )
  assert.equal(dataOf(next).annotations[0].annotation_key, 'ANNOT002')

  const neither = await run(() => T.getAnnotations(client, {}))
  assert.equal(errorOf(neither).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// create_note
// ---------------------------------------------------------------------------

test('create_note: posts note with write token, verifies re-read, supports standalone', async () => {
  let postReq: MockRequest | null = null
  let stored: any = null
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (req.method === 'GET' && p === '/users/123/items/PARENT01') return { status: 200, body: zitem('PARENT01', {}) }
    if (req.method === 'POST' && p === '/users/123/items') {
      postReq = req
      const body = req.body[0]
      stored = zitem(
        'NOTE0001',
        { itemType: 'note', parentItem: body.parentItem, note: body.note, tags: body.tags },
        { version: 37600 },
      )
      return { status: 200, body: { successful: { '0': { key: 'NOTE0001', version: 37600 } } }, headers: { 'Last-Modified-Version': '37600' } }
    }
    if (req.method === 'GET' && p === '/users/123/items/NOTE0001') return { status: 200, body: stored }
    return { status: 404, text: 'Item does not exist' }
  })

  const html = '<h1>My Title</h1>\n<p>Body</p>'
  const env = await run(() => T.createNote(client, { item_key: 'PARENT01', title: 'My Title', content: '<p>Body</p>', tags: ['t1'] }))
  const d = dataOf(env)
  assert.equal(d.note_key, 'NOTE0001')
  assert.equal(d.note, html)
  assert.equal(d.verified, true)
  assert.equal(d.title, 'My Title')
  const token = postReq!.headers.get('Zotero-Write-Token') ?? ''
  assert.match(token, /^[0-9a-f]{32}$/)
  assert.deepEqual(postReq!.body, [{ itemType: 'note', note: html, tags: [{ tag: 't1' }], parentItem: 'PARENT01' }])

  const solo = await run(() => T.createNote(client, { title: 'Solo', content: '<p>x</p>' }))
  dataOf(solo)
  assert.equal(postReq!.body[0].parentItem, undefined)
  assert.equal(postReq!.body[0].note, '<h1>Solo</h1>\n<p>x</p>')
})

// ---------------------------------------------------------------------------
// update_note
// ---------------------------------------------------------------------------

test('update_note: PATCH with If-Unmodified-Since-Version, verify and 412 mapping', async () => {
  let patchReq: MockRequest | null = null
  let currentNote = '<p>old</p>'
  let version = 10
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (req.method === 'GET' && p === '/users/123/items/NOTE0001')
      return { status: 200, body: zitem('NOTE0001', { itemType: 'note', note: currentNote }, { version }) }
    if (req.method === 'PATCH' && p === '/users/123/items/NOTE0001') {
      patchReq = req
      if (Number(req.headers.get('If-Unmodified-Since-Version')) !== version) {
        return { status: 412, text: 'Item has been modified since specified version' }
      }
      currentNote = req.body.note
      version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(version) } }
    }
    return { status: 404, text: 'Item does not exist' }
  })

  const e1 = await run(() => T.updateNote(client, { note_key: 'NOTE0001', content: '<p>new</p>', expected_version: 10 }))
  const d1 = dataOf(e1)
  assert.equal(patchReq!.headers.get('If-Unmodified-Since-Version'), '10')
  assert.deepEqual(patchReq!.body, { note: '<p>new</p>' })
  assert.equal(d1.note, '<p>new</p>')
  assert.equal(d1.version, 11)
  assert.equal(d1.verified, true)

  const stale = await run(() => T.updateNote(client, { note_key: 'NOTE0001', content: '<p>stale</p>', expected_version: 10 }))
  assert.equal(errorOf(stale).code, 'VERSION_CONFLICT')
  assert.equal(currentNote, '<p>new</p>')

  const badVersion = await run(() => T.updateNote(client, { note_key: 'NOTE0001', content: 'x', expected_version: -1 }))
  assert.equal(errorOf(badVersion).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// add_tags
// ---------------------------------------------------------------------------

test('add_tags: merges tags, skips duplicates, verifies and reports success', async () => {
  const store = new Map<string, { tags: any[]; version: number }>([
    ['ITEM0001', { tags: [{ tag: 'Bias control', type: 1 }], version: 5 }],
    ['ITEM0002', { tags: [], version: 7 }],
  ])
  const patches: MockRequest[] = []
  const client = mockClient((req) => {
    const p = req.url.pathname
    const key = p.split('/').pop() ?? ''
    const s = store.get(key)
    if (req.method === 'GET' && s) return { status: 200, body: zitem(key, { tags: s.tags }, { version: s.version }) }
    if (req.method === 'PATCH' && s) {
      patches.push(req)
      if (Number(req.headers.get('If-Unmodified-Since-Version')) !== s.version) {
        return { status: 412, text: 'Item has been modified since specified version' }
      }
      s.tags = req.body.tags
      s.version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(s.version) } }
    }
    return { status: 404, text: 'Item does not exist' }
  })

  const env = await run(() => T.addTags(client, { item_keys: ['ITEM0001', 'ITEM0002'], tags: ['bias control', 'NewTag'] }))
  const d = dataOf(env)
  assert.equal(d.succeeded, 2)
  assert.equal(d.failed, 0)
  const r1 = d.results.find((r: any) => r.item_key === 'ITEM0001')
  const r2 = d.results.find((r: any) => r.item_key === 'ITEM0002')
  assert.deepEqual(r1.added, ['NewTag'])
  assert.deepEqual(r1.already_present, ['bias control'])
  assert.equal(r1.verified, true)
  assert.deepEqual(r2.added, ['bias control', 'NewTag'])
  assert.equal(patches.length, 2)
  assert.equal(patches[0].headers.get('If-Unmodified-Since-Version'), '5')
  assert.deepEqual(patches[0].body.tags, [
    { tag: 'Bias control', type: 1 },
    { tag: 'NewTag' },
  ])
  assert.deepEqual(store.get('ITEM0001')!.tags.map((t) => t.tag), ['Bias control', 'NewTag'])
  assert.deepEqual(store.get('ITEM0002')!.tags.map((t) => t.tag), ['bias control', 'NewTag'])
})

test('add_tags: partial failure is reported as failure with per-item results', async () => {
  const store = new Map<string, { tags: any[]; version: number }>([
    ['ITEM0001', { tags: [], version: 5 }],
    ['ITEM0003', { tags: [], version: 9 }],
  ])
  const client = mockClient((req) => {
    const p = req.url.pathname
    const key = p.split('/').pop() ?? ''
    const s = store.get(key)
    if (req.method === 'GET' && s) return { status: 200, body: zitem(key, { tags: s.tags }, { version: s.version }) }
    if (req.method === 'PATCH' && s) {
      if (key === 'ITEM0003') return { status: 412, text: 'Item has been modified since specified version' }
      s.tags = req.body.tags
      s.version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(s.version) } }
    }
    return { status: 404, text: 'Item does not exist' }
  })
  const env = await run(() => T.addTags(client, { item_keys: ['ITEM0001', 'ITEM0003'], tags: ['Partial'] }))
  const err = errorOf(env)
  assert.equal(err.code, 'VERSION_CONFLICT')
  assert.equal(err.details.succeeded, 1)
  assert.equal(err.details.failed, 1)
  const results = err.details.results
  assert.equal(results.find((r: any) => r.item_key === 'ITEM0001').success, true)
  assert.equal(results.find((r: any) => r.item_key === 'ITEM0003').success, false)
  assert.equal(results.find((r: any) => r.item_key === 'ITEM0003').error.code, 'VERSION_CONFLICT')

  const tooMany = Array.from({ length: 21 }, (_, i) => 'ITEM' + String(1000 + i).padStart(4, '0'))
  const envMany = await run(() => T.addTags(client, { item_keys: tooMany, tags: ['x'] }))
  assert.equal(errorOf(envMany).code, 'INVALID_ARGUMENT')

  const badTag = await run(() => T.addTags(client, { item_keys: ['ITEM0001'], tags: ['  '] }))
  assert.equal(errorOf(badTag).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// update_item
// ---------------------------------------------------------------------------

test('update_item: whitelist validation, year->date, PATCH and verification', async () => {
  const state = {
    data: { itemType: 'journalArticle', title: 'Old', date: '2020', DOI: '10.1/old', abstractNote: 'abs' } as Record<string, any>,
    version: 20,
  }
  let patchReq: MockRequest | null = null
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (req.method === 'GET' && p === '/users/123/items/ITEM0001')
      return { status: 200, body: zitem('ITEM0001', state.data, { version: state.version }) }
    if (req.method === 'PATCH' && p === '/users/123/items/ITEM0001') {
      patchReq = req
      if (Number(req.headers.get('If-Unmodified-Since-Version')) !== state.version) {
        return { status: 412, text: 'Item has been modified since specified version' }
      }
      Object.assign(state.data, req.body)
      state.version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(state.version) } }
    }
    return { status: 404, text: 'Item does not exist' }
  })

  const env = await run(() =>
    T.updateItem(client, { item_key: 'ITEM0001', changes: { title: 'New title', year: '2024' }, expected_version: 20 }),
  )
  const d = dataOf(env)
  assert.equal(patchReq!.headers.get('If-Unmodified-Since-Version'), '20')
  assert.deepEqual(patchReq!.body, { title: 'New title', date: '2024' })
  assert.deepEqual(d.updated_fields.slice().sort(), ['date', 'title'])
  assert.equal(d.verified, true)
  assert.equal(d.item.title, 'New title')
  assert.equal(d.item.year, '2024')
  assert.equal(state.data.DOI, '10.1/old')

  for (const changes of [
    { itemType: 'book' },
    { ISBN: '123' },
    { title: 123 },
    { year: '24' },
    { date: '2024', year: '2024' },
    { key: 'ABC' },
    {},
  ]) {
    const bad = await run(() => T.updateItem(client, { item_key: 'ITEM0001', changes: changes as any, expected_version: state.version }))
    assert.equal(errorOf(bad).code, 'INVALID_ARGUMENT', JSON.stringify(changes))
  }

  const stale = await run(() =>
    T.updateItem(client, { item_key: 'ITEM0001', changes: { title: 'Overwrite attempt' }, expected_version: 20 }),
  )
  assert.equal(errorOf(stale).code, 'VERSION_CONFLICT')
  assert.equal(state.data.title, 'New title')
})

// ---------------------------------------------------------------------------
// manage_collection
// ---------------------------------------------------------------------------

test('manage_collection: create (with parent) and rename with version', async () => {
  const cols = new Map<string, any>()
  const createdKeys = ['COLL0001', 'COLL0002']
  let createCount = 0
  cols.set('TOPCOL01', zitem('TOPCOL01', { itemType: 'collection', name: 'Parent', parentCollection: false }, { version: 40 }))
  cols.set('COLL0001', zitem('COLL0001', { itemType: 'collection', name: 'Old Name', parentCollection: false }, { version: 55 }))
  const postRequests: MockRequest[] = []
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/collections' && req.method === 'POST') {
      postRequests.push(req)
      const body = req.body[0]
      const key = createdKeys[createCount++]
      cols.set(key, zitem(key, { itemType: 'collection', name: body.name, parentCollection: body.parentCollection }, { version: 50 + createCount }))
      return { status: 200, body: { successful: { '0': { key, version: 50 + createCount } } }, headers: { 'Last-Modified-Version': String(50 + createCount) } }
    }
    if (req.method === 'GET' && p.startsWith('/users/123/collections/')) {
      const key = p.split('/').pop()!
      const col = cols.get(key)
      if (col) return { status: 200, body: col }
      return { status: 404, text: 'Collection not found' }
    }
    if (req.method === 'PATCH' && p === '/users/123/collections/COLL0001') {
      const col = cols.get('COLL0001')!
      if (Number(req.headers.get('If-Unmodified-Since-Version')) !== col.version) {
        return { status: 412, text: 'Collection has been modified since specified version' }
      }
      col.data.name = req.body.name
      col.version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(col.version) } }
    }
    return { status: 404, text: 'Not found' }
  })

  const createRoot = await run(() => T.manageCollection(client, { action: 'create', name: 'New Col' }))
  const dRoot = dataOf(createRoot)
  assert.equal(dRoot.collection_key, 'COLL0001')
  assert.equal(dRoot.parent_key, null)
  assert.equal(dRoot.verified, true)
  assert.deepEqual(postRequests[0].body, [{ name: 'New Col', parentCollection: false }])
  assert.match(postRequests[0].headers.get('Zotero-Write-Token') ?? '', /^[0-9a-f]{32}$/)
  assert.equal(cols.get('COLL0001')!.data.name, 'New Col')

  const createChild = await run(() => T.manageCollection(client, { action: 'create', name: 'Child Col', parent_key: 'TOPCOL01' }))
  const dChild = dataOf(createChild)
  assert.equal(dChild.collection_key, 'COLL0002')
  assert.equal(dChild.parent_key, 'TOPCOL01')
  assert.deepEqual(postRequests[1].body, [{ name: 'Child Col', parentCollection: 'TOPCOL01' }])

  // rename the first created collection (currently name 'New Col', version 51)
  const versionNow = cols.get('COLL0001')!.version
  const rename = await run(() =>
    T.manageCollection(client, { action: 'rename', collection_key: 'COLL0001', name: 'Renamed', expected_version: versionNow }),
  )
  const dRename = dataOf(rename)
  assert.equal(dRename.previous_name, 'New Col')
  assert.equal(dRename.name, 'Renamed')
  assert.equal(dRename.verified, true)
  assert.equal(cols.get('COLL0001')!.data.name, 'Renamed')

  const stale = await run(() =>
    T.manageCollection(client, { action: 'rename', collection_key: 'COLL0001', name: 'Stale', expected_version: versionNow }),
  )
  assert.equal(errorOf(stale).code, 'VERSION_CONFLICT')
  assert.equal(cols.get('COLL0001')!.data.name, 'Renamed')

  const noVersion = await run(() =>
    T.manageCollection(client, { action: 'rename', collection_key: 'COLL0001', name: 'X' }),
  )
  assert.equal(errorOf(noVersion).code, 'INVALID_ARGUMENT')
})

// ---------------------------------------------------------------------------
// set_item_collections
// ---------------------------------------------------------------------------

test('set_item_collections: add/remove/replace, validation and partial failure', async () => {
  const cols = [
    zitem('COLL0001', { itemType: 'collection', name: 'C1', parentCollection: false }),
    zitem('COLL0002', { itemType: 'collection', name: 'C2', parentCollection: false }),
  ]
  const store = new Map<string, { collections: string[]; version: number }>([
    ['ITEM0001', { collections: ['COLL0001'], version: 10 }],
    ['ITEM0002', { collections: [], version: 12 }],
  ])
  const failKeys = new Set<string>()
  const patches: MockRequest[] = []
  const client = mockClient((req) => {
    const p = req.url.pathname
    if (p === '/users/123/collections' && req.method === 'GET')
      return { status: 200, body: cols, headers: { 'Total-Results': '2' } }
    const key = p.split('/').pop() ?? ''
    const s = store.get(key)
    if (req.method === 'GET' && p.startsWith('/users/123/items/') && s)
      return { status: 200, body: zitem(key, { collections: s.collections }, { version: s.version }) }
    if (req.method === 'PATCH' && p.startsWith('/users/123/items/') && s) {
      patches.push(req)
      if (failKeys.has(key) || Number(req.headers.get('If-Unmodified-Since-Version')) !== s.version) {
        return { status: 412, text: 'Item has been modified since specified version' }
      }
      s.collections = req.body.collections
      s.version += 1
      return { status: 204, headers: { 'Last-Modified-Version': String(s.version) } }
    }
    return { status: 404, text: 'Item does not exist' }
  })

  const add = await run(() =>
    T.setItemCollections(client, { item_keys: ['ITEM0001', 'ITEM0002'], collection_keys: ['COLL0002'], operation: 'add' }),
  )
  const dAdd = dataOf(add)
  assert.equal(dAdd.succeeded, 2)
  const a1 = dAdd.results.find((r: any) => r.item_key === 'ITEM0001')
  const a2 = dAdd.results.find((r: any) => r.item_key === 'ITEM0002')
  assert.deepEqual(a1.collections, ['COLL0001', 'COLL0002'])
  assert.deepEqual(a2.collections, ['COLL0002'])
  assert.equal(a1.changed, true)
  assert.equal(a2.changed, true)
  assert.equal(patches.length, 2)

  const beforePatches = patches.length
  const remove = await run(() =>
    T.setItemCollections(client, { item_keys: ['ITEM0001', 'ITEM0002'], collection_keys: ['COLL0001'], operation: 'remove' }),
  )
  const dRemove = dataOf(remove)
  const r1 = dRemove.results.find((r: any) => r.item_key === 'ITEM0001')
  const r2 = dRemove.results.find((r: any) => r.item_key === 'ITEM0002')
  assert.deepEqual(r1.collections, ['COLL0002'])
  assert.equal(r1.changed, true)
  assert.equal(r2.changed, false)
  assert.deepEqual(r2.collections, ['COLL0002'])
  assert.equal(patches.length, beforePatches + 1)

  const replace = await run(() =>
    T.setItemCollections(client, { item_keys: ['ITEM0001'], collection_keys: ['COLL0001', 'COLL0002'], operation: 'replace' }),
  )
  const dReplace = dataOf(replace)
  assert.deepEqual(dReplace.results[0].collections.slice().sort(), ['COLL0001', 'COLL0002'])
  assert.equal(dReplace.results[0].changed, true)

  const missing = await run(() =>
    T.setItemCollections(client, { item_keys: ['ITEM0001'], collection_keys: ['MISS0001'], operation: 'add' }),
  )
  assert.equal(errorOf(missing).code, 'INVALID_ARGUMENT')
  assert.deepEqual(errorOf(missing).details.missing_collection_keys, ['MISS0001'])

  // partial failure: ITEM0002 needs a PATCH (add COLL0001) but the fake rejects with 412
  store.set('ITEM0002', { collections: ['COLL0002'], version: 15 })
  failKeys.add('ITEM0002')
  const partial = await run(() =>
    T.setItemCollections(client, { item_keys: ['ITEM0001', 'ITEM0002'], collection_keys: ['COLL0001'], operation: 'add' }),
  )
  const perr = errorOf(partial)
  assert.equal(perr.code, 'VERSION_CONFLICT')
  assert.equal(perr.details.succeeded, 1)
  assert.equal(perr.details.failed, 1)
  assert.equal(perr.details.results.find((r: any) => r.item_key === 'ITEM0001').success, true)
  assert.equal(perr.details.results.find((r: any) => r.item_key === 'ITEM0002').success, false)

  // expected_versions override is passed as If-Unmodified-Since-Version
  failKeys.clear()
  const lastPatch = patches.length
  const expected = await run(() =>
    T.setItemCollections(client, {
      item_keys: ['ITEM0001'],
      collection_keys: ['COLL0001'],
      operation: 'remove',
      expected_versions: { ITEM0001: 999 },
    }),
  )
  assert.equal(errorOf(expected).code, 'VERSION_CONFLICT')
  assert.equal(patches[lastPatch].headers.get('If-Unmodified-Since-Version'), '999')
})