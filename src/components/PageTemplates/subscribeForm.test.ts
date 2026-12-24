/**
 * The two sign-up forms this app draws itself: the box, its mistake and its result (ACC-4, ACC-5). Both are JSX and
 * cannot load under this repo's `node --test`, so their tags are read; where the focus lands is proved in a browser.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jsxTags, type JsxTag } from '../../testSupport/jsxSweep.ts';

const FORMS: Readonly<Record<string, JsxTag[]>> = Object.fromEntries(
  Object.entries({ 'the sign-up page': './SubscribeClient.tsx', 'the holding page': '../Parked/SignupForm.tsx' }).map(([name, file]) => [
    name,
    jsxTags(readFileSync(new URL(file, import.meta.url), 'utf8')),
  ]),
);
const boxOf = (tags: readonly JsxTag[]): JsxTag => tags.find((t) => t.tag === 'input' && t.attrs.type === '"email"')!;

/** An error a screen reader is told about: it is announced, and the box points at it. */
const tied = (tags: readonly JsxTag[], field: JsxTag): boolean =>
  tags.some((t) => t.attrs.role === '"alert"' && !!t.attrs.id && (field.attrs['aria-describedby'] ?? '').includes(t.attrs.id.slice(1, -1)));

for (const [name, tags] of Object.entries(FORMS)) {
  const box = boxOf(tags);

  test(`[A11Y ACC-4 ALLOW] ${name}: the box has a label anyone can see, and the browser can fill it in`, () => {
    const label = tags.find((t) => t.tag === 'label');
    assert.ok(label && label.attrs.htmlFor === box.attrs.id, 'the label is tied to the box');
    assert.doesNotMatch(label.attrs.className ?? '', /sr-only/);
    assert.equal(box.attrs.autoComplete, '"email"');
    assert.equal(box.attrs.name, '"email"');
  });

  test(`[A11Y ACC-5 ALLOW] ${name}: a mistake is announced and tied to the box, in the site's words and not the browser's`, () => {
    assert.ok(tied(tags, box));
    assert.ok('aria-invalid' in box.attrs);
    assert.ok('noValidate' in (tags.find((t) => t.tag === 'form')?.attrs ?? {}));
  });

  test(`[A11Y ACC-5 ALLOW] ${name}: sending never takes the focus away, and the result can take it`, () => {
    const send = tags.find((t) => t.attrs.type === '"submit"')!;
    assert.ok(!('disabled' in box.attrs) && !('disabled' in send.attrs), 'a browser drops the focus from a control switched off under it');
    assert.ok('aria-disabled' in send.attrs, 'the button still says it is busy');
    assert.ok(tags.some((t) => t.attrs.tabIndex === '{-1}' && 'ref' in t.attrs), 'the form goes away when it is sent, so its result is a place to land');
  });
}

test('[A11Y ACC-10 ALLOW] the sign-up page: the box keeps its height in a column: `flex-1` there makes `h-12` nothing', () => {
  assert.match(boxOf(FORMS['the sign-up page']).attrs.className ?? '', /\bmin-h-12\b/);
});

test('[A11Y ACC-5 REFUSE] the check sees an error no one is told about, and one tied to nothing', () => {
  const ok = (source: string): boolean => {
    const tags = jsxTags(source);
    return tied(tags, tags.find((t) => t.tag === 'input')!);
  };
  assert.equal(ok('<form><input /><div className="text-red-600">x</div></form>'), false);
  assert.equal(ok('<form><input /><p id={errorId} role="alert">x</p></form>'), false);
  assert.equal(ok('<form><input aria-describedby={wrong ? errorId : undefined} /><p id={errorId} role="alert">x</p></form>'), true);
});
