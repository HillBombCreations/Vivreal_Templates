import { test } from 'node:test';
import assert from 'node:assert/strict';
import { everyTag, jsxTags, type JsxTag } from './testSupport/jsxSweep.ts';

/** The accessibility rules a source line can break with no sign on screen. Each check has its REFUSE beside it. */

const TAGS = everyTag();
const where = (t: JsxTag & { file: string }): string => `${t.file}:${t.line} <${t.tag}>`;

/* A box that scrolls is one a keyboard can reach, with a name that says what it is (ACC-11). */

const SCROLL_BOX = /overflow-(?:[xy]-)?(?:auto|scroll)\b|overflow[XY]?: *['"](?:auto|scroll)/;
const scrolls = (t: JsxTag): boolean => SCROLL_BOX.test(`${t.attrs.className ?? ''} ${t.attrs.style ?? ''}`);

/** A tag that scrolls by its own class or style and is no named keyboard stop. A spread hides nothing here: write the attributes. */
function silentScroller(t: JsxTag): boolean {
  const named = 'role' in t.attrs && ('aria-label' in t.attrs || 'aria-labelledby' in t.attrs);
  return scrolls(t) && !(t.attrs.tabIndex === '{0}' && named);
}

test('[A11Y-9 ALLOW] every box that scrolls is a named keyboard stop', () => {
  assert.ok(TAGS.filter(scrolls).length >= 3, 'control: the boxes that scroll were read');
  assert.deepEqual(TAGS.filter(silentScroller).map(where), []);
});

test('[A11Y-9 REFUSE] the check sees a box of words that scrolls, and lets a named stop and a plain box through', () => {
  const silent = (source: string): number => jsxTags(source).filter(silentScroller).length;
  assert.equal(silent('<div className="mt-6 overflow-x-auto"><table /></div>'), 1);
  assert.equal(silent("<div style={{ overflowY: 'auto' }} />"), 1);
  assert.equal(silent('<div tabIndex={-1} role="region" aria-label="Story" className="overflow-y-auto" />'), 1, 'a script can focus it, a keyboard cannot');
  assert.equal(silent('<div tabIndex={0} className="overflow-y-auto" />'), 1, 'a stop with no name');
  assert.equal(silent('<div tabIndex={0} role="region" aria-label="Story" className="overflow-y-auto" />'), 0);
  assert.equal(silent('<div className="overflow-hidden rounded-xl" />'), 0);
});
