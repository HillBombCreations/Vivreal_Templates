/** The two trims answer as the expressions they stand for, and read a long run of slashes once (MENU-LINK-SLASHES). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimEndSlashes, trimSlashes } from './trimSlashes.ts';

/** Every text of up to seven characters made of slashes and letters. */
const texts = [''];
for (let from = 0, length = 1; length <= 7; length += 1) {
  const to = texts.length;
  for (; from < to; from += 1) texts.push(`${texts[from]}/`, `${texts[from]}a`);
}

test('ALLOW: the same answer as the expressions, on every short text', () => {
  assert.equal(new Set(texts).size, 255);
  for (const text of texts) {
    assert.equal(trimEndSlashes(text), text.replace(/\/+$/, ''), JSON.stringify(text));
    assert.equal(trimSlashes(text), text.replace(/^\/+|\/+$/g, ''), JSON.stringify(text));
  }
});

/** How many characters the trim looks at. */
function looks(trim: (path: string) => string, text: string): number {
  let count = 0;
  const counted = new Proxy(Object(text), {
    get(target, key) {
      if (/^\d+$/.test(String(key))) count += 1;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  trim(counted);
  return count;
}

test('REFUSE: a run of slashes that does not end the text is not read again from each of its slashes', () => {
  assert.equal(looks(trimEndSlashes, `/a${'/'.repeat(1000)}b`), 1);
  assert.equal(looks(trimEndSlashes, `/a${'/'.repeat(1000)}`), 1001, 'control: each slash taken off is looked at once');
  assert.equal(looks(trimSlashes, `${'/'.repeat(1000)}a`), 1001);
});
