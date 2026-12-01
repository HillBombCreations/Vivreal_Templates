/**
 * D-112 (release D walk fix plan revision 7; walk B lane 8, W-653-6): a
 * visitor who asked for less motion gets no page cross-fade. The browser leg
 * is `scripts/view-transition-motion.mjs` (not in `npm test`, it starts a
 * browser); these are its pure parts, fed the real stylesheet and planted
 * inputs, so a PASS can fail. Namespace import, exports asserted first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as motion from './view-transition-motion.mjs';

const CSS = fs.readFileSync(motion.GLOBALS_CSS, 'utf8');
const RULE = `@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-image-pair(*),
  ::view-transition-old(*),
  ::view-transition-new(*) {
    animation: none !important;
  }
}`;

/** Where the `@layer base { ... }` block of `css` ends. */
function layerBaseEnd(css) {
  const open = css.indexOf('{', css.indexOf('@layer base'));
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && (depth -= 1) === 0) return i;
  }
  return -1;
}

test('D-112 ALLOW: the site stylesheet turns every view transition animation off under reduced motion, outside any layer', () => {
  assert.equal(typeof motion.reducedMotionRule, 'function', 'reducedMotionRule is exported');
  assert.equal(typeof motion.ruleGaps, 'function', 'ruleGaps is exported');
  const rule = motion.reducedMotionRule(CSS);
  assert.ok(rule, 'globals.css holds a reduced-motion rule for the view transition');
  assert.deepEqual(motion.ruleGaps(rule), []);
  const end = layerBaseEnd(CSS);
  assert.ok(end > 0, 'the base layer is found');
  assert.ok(CSS.indexOf(rule) > end, 'unlayered: after the base layer closes');
});

test('the rule check fails no rule, a rule missing a pseudo element, or one that keeps an animation', () => {
  assert.equal(typeof motion.reducedMotionRule, 'function', 'reducedMotionRule is exported');
  assert.equal(motion.reducedMotionRule('body { color: red; }'), null);
  assert.match(motion.ruleGaps(null).join(' '), /no reduced-motion rule/);
  assert.match(motion.ruleGaps(RULE.replace('  ::view-transition-old(*),\n', '')).join(' '), /does not name ::view-transition-old/);
  assert.match(motion.ruleGaps(RULE.replace('animation: none', 'animation: fade 1s')).join(' '), /animation: none/);
});

test('the rule reader skips a reduced-motion block about something else and finds the view transition one', () => {
  const other = '@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }';
  assert.equal(motion.reducedMotionRule(`${other}\n${RULE}`), RULE);
  assert.equal(motion.reducedMotionRule(other), null);
});

test('the motion page carries the rule, and no rule at all for the without leg', () => {
  assert.ok(motion.motionPage(RULE).includes(`<style>${RULE}</style>`));
  assert.ok(motion.motionPage(null).includes('<style></style>'));
  assert.ok(motion.motionPage(RULE).includes('id="swap"'), 'the element the transition swaps');
});

const ran = (n) => ({ supported: true, names: Array.from({ length: n }, () => '::view-transition-old(root)') });

test('verdict PASS: none with reduced motion and the rule, some with no preference, some with no rule', () => {
  assert.equal(typeof motion.checkViewTransitionMotion, 'function', 'checkViewTransitionMotion is exported');
  assert.deepEqual(motion.checkViewTransitionMotion({ rule: RULE, runs: { reducedWithRule: ran(0), normalWithRule: ran(5), reducedWithoutRule: ran(5) } }), []);
});

test('verdict FAIL: the fade still running under reduced motion, none for everyone else, a browser that drops it alone, or no view transitions', () => {
  assert.equal(typeof motion.checkViewTransitionMotion, 'function', 'checkViewTransitionMotion is exported');
  const check = (runs, rule = RULE) => motion.checkViewTransitionMotion({ rule, runs }).join(' ');
  assert.match(check({ reducedWithRule: ran(5), normalWithRule: ran(5), reducedWithoutRule: ran(5) }), /fade still runs/);
  assert.match(check({ reducedWithRule: ran(0), normalWithRule: ran(0), reducedWithoutRule: ran(5) }), /blind/);
  assert.match(check({ reducedWithRule: ran(0), normalWithRule: ran(5), reducedWithoutRule: ran(0) }), /drops it by itself/);
  assert.match(check({ reducedWithRule: { supported: false, names: [] }, normalWithRule: ran(5), reducedWithoutRule: ran(5) }), /no view transitions/);
  assert.match(check({ reducedWithRule: ran(0), normalWithRule: ran(5) }), /reducedWithoutRule: not measured/);
  assert.match(check({ reducedWithRule: ran(0), normalWithRule: ran(5), reducedWithoutRule: ran(5) }, null), /no reduced-motion rule/);
});
