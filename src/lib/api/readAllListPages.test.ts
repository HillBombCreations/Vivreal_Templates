// F286r item 2 (Templates PR #228 review note): the detail route's getAllCollectionItems and the page list's
// readCollectionPageList combined their pages with two copies of the same code. Both now go through
// readAllListPages; these pin how a list's fields combine, and that neither reader keeps a copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAllListPages, type ListPageRead } from './readAllPages.ts';

function pages(list: ListPageRead<number>[]) {
  const calls: Array<[number, number]> = [];
  return {
    calls,
    read: async (skip: number, limit: number) => {
      calls.push([skip, limit]);
      return list[calls.length - 1];
    },
  };
}

const page = (over: Partial<ListPageRead<number>>): ListPageRead<number> => ({
  items: [1, 2],
  totalCount: 4,
  degraded: false,
  sourceCount: 2,
  fromFloor: false,
  richTextImageUrls: {},
  ...over,
});

test('F286r ALLOW: every page combines: rows sum, a floor page marks the list, the maps merge', async () => {
  const api = pages([
    // The floor page first, so a later live page cannot clear the mark.
    page({ items: [1, 2], sourceCount: 3, fromFloor: true, richTextImageUrls: { a: 'A' } }),
    page({ items: [3, 4], sourceCount: 2, richTextImageUrls: { b: 'B' } }),
  ]);
  const all = await readAllListPages(api.read, { pageSize: 2 });
  assert.deepEqual(all, {
    items: [1, 2, 3, 4],
    totalCount: 4,
    sourceCount: 5,
    degraded: false,
    fromFloor: true,
    richTextImageUrls: { a: 'A', b: 'B' },
    truncated: false,
  });
  assert.deepEqual(api.calls, [[0, 2], [2, 2]]);
});

test('F286r REFUSE: all live pages are never marked from the floor, and a degraded page stops the list degraded', async () => {
  const live = await readAllListPages(pages([page({}), page({ items: [3, 4] })]).read, { pageSize: 2 });
  assert.equal(live.fromFloor, false);
  const api = pages([page({ degraded: true, fromFloor: false }), page({ items: [3, 4] })]);
  const cut = await readAllListPages(api.read, { pageSize: 2 });
  assert.equal(cut.degraded, true);
  assert.equal(api.calls.length, 1);
});

test('F286r REFUSE: a list past maxItems answers truncated', async () => {
  const all = await readAllListPages(pages([page({ totalCount: 10 }), page({ totalCount: 10, items: [3, 4] })]).read, { pageSize: 2, maxItems: 4 });
  assert.equal(all.truncated, true);
  assert.equal(all.items.length, 4);
});

test('F286r REFUSE: neither list reader keeps its own copy of the combining code', () => {
  for (const rel of ['./floor/pageList.ts', './collections/index.ts']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /readAllListPages</, `${rel} reads through readAllListPages`);
    assert.doesNotMatch(src, /sourceCount \+=|fromFloor \|\|=|readAllPages</, rel);
  }
});
