/** The holding page's colours (ACC-2): the owner's accent stays as it is, and the words in it and on it read. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drawnRatio } from '@hillbombcreations/site-renderer/contrast';
import { PARKED_GROUND, parkedAccent } from './accent.ts';

const CSS = readFileSync(new URL('../../app/pk/[host]/parked.css', import.meta.url), 'utf8');
const token = (name: string): string => new RegExp(`--${name}: *(#[0-9a-f]{6});`).exec(CSS)?.[1] ?? '';
const rule = (selector: string): string => CSS.split('}').find((r) => r.split('{')[0].split('*/').pop()!.trim() === selector)?.split('{')[1] ?? '';
const ratio = (ink: string, ground: string): number => drawnRatio(ink, ground) ?? 0;

/** Dark, mid, pale, short form, and the paper's own colour. */
const ACCENTS = ['#111827', '#365b99', '#e0b050', '#f2c94c', '#fc4', '#fbfaf8'];

test('[A11Y ACC-2 ALLOW] any accent: the button keeps it, its words read on it, and the business name reads on the page', () => {
  assert.equal(token('page'), PARKED_GROUND);
  for (const accent of ACCENTS) {
    const style = parkedAccent(accent);
    assert.equal(style['--accent'], accent);
    assert.ok(ratio(style['--on-accent'], accent) >= 4.5, `${accent}: the button's words`);
    assert.ok(ratio(style['--accent-words'], PARKED_GROUND) >= 3, `${accent}: the name, large words`);
  }
  assert.equal(parkedAccent('#365b99')['--accent-words'], '#365b99', 'an accent that reads is left alone');
  assert.deepEqual(parkedAccent(null), {});
});

test('[A11Y ACC-2 REFUSE] the same measure fails white words on a pale accent, and that accent as the name', () => {
  assert.ok(ratio('#ffffff', '#f2c94c') < 4.5);
  assert.ok(ratio('#f2c94c', PARKED_GROUND) < 3);
});

test('[A11Y ACC-2 ALLOW] the page draws them: the name, the button, the box\'s edge, the ring and the mark', () => {
  assert.match(rule('.business'), /color: var\(--accent-words\)/);
  assert.match(rule('.submit'), /background: var\(--accent\);\s*color: var\(--on-accent\)/);
  assert.ok(ratio(token('accent-words'), PARKED_GROUND) >= 4.5 && ratio(token('on-accent'), token('accent')) >= 4.5, 'with no accent of the owner\'s');
  assert.match(rule('.field'), /border: 1px solid var\(--line\)/);
  assert.ok(Math.min(ratio(token('line'), token('card')), ratio(token('line'), PARKED_GROUND)) >= 3, 'the edge of the box');
  assert.match(CSS, /:focus-visible \{\s*outline: 2px solid var\(--ink\)/, 'the ring never depends on the accent');
  assert.match(rule('.field::placeholder'), /color: var\(--ink-soft\);\s*opacity: 1;/, 'left alone, an iPhone draws the hint at 2.35');
  assert.match(rule('.mark'), /color: var\(--ink-soft\)/);
  assert.ok(ratio(token('ink-soft'), PARKED_GROUND) >= 4.5);
});

test('[A11Y ACC-2 REFUSE] the same measure fails the old edge and the old mark', () => {
  assert.ok(ratio('#e5e7eb', '#ffffff') < 3);
  assert.ok(ratio('#9ca3af', PARKED_GROUND) < 4.5);
});
