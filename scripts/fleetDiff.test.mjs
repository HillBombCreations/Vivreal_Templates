// The classified full-fleet diff (scripts/fleet-diff.mjs), release E OQ-E2 / D-E-3: the signature pass, then the
// expected-change manifest. A planned difference passes; any other is NOT PLANNED and stops the flip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, compareFleet, differingKinds, signature, stableUrl } from './fleet-diff.mjs';

const page = ({ title = 'Bakery', text = 'Fresh bread daily', links = ['/menu', '/about'], canonical = 'https://bakery.example.test/', img = '' } = {}) => ({
  status: 200,
  headers: { 'content-type': 'text/html' },
  body: `<html><head><title>${title}</title><link rel="canonical" href="${canonical}"><meta name="vivreal-site-marker" content="site-a"></head>
<body><main><h1>${text}</h1>${links.map((l) => `<a href="${l}"></a>`).join('')}${img}<script>window.t="abc"</script></main></body></html>`,
});

test('signature REFUSE: signed query strings, trace ids and script bodies never count as a difference', () => {
  const a = page({ links: ['/menu?X-Amz-Signature=aaa&X-Amz-Expires=60&size=2', '/about'], text: 'Fresh bread daily 0123456789abcdef0123456789abcdef' });
  const b = page({ links: ['/menu?X-Amz-Signature=bbb&X-Amz-Expires=90&size=2', '/about'], text: 'Fresh bread daily fedcba9876543210fedcba9876543210' });
  assert.deepEqual(differingKinds(signature(a), signature(b)), []);
  assert.equal(stableUrl('https://m.example.test/p.jpg?Expires=1&Signature=s&Key-Pair-Id=k&w=640'), 'https://m.example.test/p.jpg?w=640');
});

test('signature ALLOW: a real change is seen, by kind', () => {
  assert.deepEqual(differingKinds(signature(page()), signature(page({ title: 'Bakery | Menu' }))), ['title']);
  assert.deepEqual(differingKinds(signature(page()), signature(page({ links: ['/menu'] }))), ['links']);
  assert.deepEqual(differingKinds(signature(page()), signature({ ...page(), status: 404 })), ['status']);
  assert.deepEqual(differingKinds(signature(page()), signature(page({ text: 'Closed' }))), ['text']);
});

const expected = [
  { host: '*', path: '*', kind: 'title', why: 'SEO-E default titles' },
  { host: 'shop.example.test', path: '/item/*', kind: 'text', why: 'F916 trimmed item page' },
];

test('classify ALLOW: a difference a manifest row names is planned, with its why', () => {
  const rows = classify([{ host: 'bakery.example.test', path: '/', kind: 'title' }, { host: 'shop.example.test', path: '/item/7', kind: 'text' }], expected);
  assert.ok(rows.every((r) => r.planned));
  assert.deepEqual(rows.map((r) => r.why), ['SEO-E default titles', 'F916 trimmed item page']);
});

test('classify REFUSE: the same kind on another host or path, or another kind, is NOT PLANNED and sorts first', () => {
  const rows = classify(
    [
      { host: 'bakery.example.test', path: '/', kind: 'title' },
      { host: 'bakery.example.test', path: '/item/7', kind: 'text' },
      { host: 'shop.example.test', path: '/', kind: 'text' },
      { host: 'shop.example.test', path: '/item/7', kind: 'status' },
    ],
    expected,
  );
  assert.deepEqual(rows.map((r) => [r.host, r.path, r.kind, r.planned]), [
    ['bakery.example.test', '/item/7', 'text', false],
    ['shop.example.test', '/', 'text', false],
    ['shop.example.test', '/item/7', 'status', false],
    ['bakery.example.test', '/', 'title', true],
  ]);
});

test('compareFleet: every listed page is compared at the bounded rate; a failed read is a failure, never a pass', async () => {
  const waits = [];
  const fetchPair = async (host, p) => {
    if (p === '/down') throw new TypeError('fetch failed');
    return { live: page(), idle: p === '/menu' ? page({ title: 'Menu' }) : page() };
  };
  const { differences, failures } = await compareFleet({
    hosts: [{ host: 'bakery.example.test', paths: ['/', '/menu', '/down'] }],
    fetchPair,
    rate: 10,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(differences, [{ host: 'bakery.example.test', path: '/menu', kind: 'title' }]);
  assert.deepEqual(failures, [{ host: 'bakery.example.test', path: '/down', error: 'TypeError' }]);
  assert.deepEqual(waits, [200, 200, 200]);
});
