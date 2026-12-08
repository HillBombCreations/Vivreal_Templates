/**
 * src/no-sideways-scroll.guard.test.ts
 *
 * Site engine 1.103.4, TPL-1 (vivreal-hq engine-1034 plan revision 4, section
 * 7, "The Templates guard"; owner rule P-no-sideways-scroll: no row of
 * controls and no page scrolls sideways). The engine's ratchet, over this
 * repository's `src`: the counts left are frozen per file and may only go
 * down. A new scroller, or one more in a listed file, fails; a file whose
 * count fell fails until its frozen number is lowered in the same change.
 * Comments are blanked first, so a scroller named in a comment counts nothing.
 *
 * Forms counted, the engine's five (its own `src/no-sideways-scroll.guard.test.ts`
 * at 1.103.4): the classes `overflow-x-auto` / `overflow-x-scroll`, the
 * arbitrary class `[overflow-x:auto]` / `[overflow-x:scroll]`, a style object
 * `overflowX: 'auto' | 'scroll'`, a CSS string `overflow-x: auto | scroll`,
 * and the two-value shorthand `overflow: auto|scroll <y>`. A bare
 * `overflow: auto` is how every vertical scroller is written, so it is not
 * counted; a sideways scroll through it is the walk's to catch.
 *
 * Left: one, the domains page's comparison table, a real table that scrolls
 * on a phone rather than squeeze four columns into 390 px.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "__fixtures__") walk(p, out);
    } else if (/\.(tsx?|css)$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}

/** Comments blanked to spaces, newlines kept (the engine guard's rule). */
function blankComments(s: string): string {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead: string) => lead + " ".repeat(m.length - lead.length));
}

const FORMS: readonly RegExp[] = [
  /\boverflow-x-(?:auto|scroll)\b/g,
  /\[overflow-x:(?:auto|scroll)\]/g,
  /\boverflowX\s*:\s*['"`](?:auto|scroll)['"`]/g,
  /(?<![\w[-])overflow-x\s*:\s*(?:auto|scroll)\b/g,
  /\boverflow\s*:\s*['"`]?(?:auto|scroll)\s+(?:auto|scroll|hidden|clip|visible)\b/g,
];

/** How many sideways scrollers a source text turns on, comments excluded. */
function sidewaysScrollers(source: string): number {
  const code = blankComments(source);
  return FORMS.reduce((n, form) => n + (code.match(form) ?? []).length, 0);
}

/** The counts left after TPL-1: 1 in 1 file. Lower a number when a scroller goes; never raise one. */
const FROZEN: Readonly<Record<string, number>> = Object.freeze({
  "src/app/sr/[site]/[v]/domains/page.tsx": 1,
});

function readTree(): Map<string, string> {
  const files = new Map<string, string>();
  for (const p of walk(join(ROOT, "src"))) files.set(relative(ROOT, p).replace(/\\/g, "/"), readFileSync(p, "utf8"));
  return files;
}

/** Every way a tree breaks the ratchet: a file over its number, an unlisted scroller, or a file under its number. */
function violations(files: ReadonlyMap<string, string>, frozen: Readonly<Record<string, number>>): string[] {
  const out: string[] = [];
  for (const [file, source] of files) {
    const n = sidewaysScrollers(source);
    const allowed = frozen[file] ?? 0;
    if (n > allowed) out.push(`${file}: ${n} sideways scroller(s), ${allowed} allowed`);
    else if (n < allowed) out.push(`${file}: ${n}, under its frozen ${allowed}; lower the number in this change`);
  }
  for (const file of Object.keys(frozen)) {
    if (!files.has(file)) out.push(`${file}: listed but not found; remove it from the frozen list`);
  }
  return out;
}

const TREE = readTree();

test("positive control: the guard read the tree, and the counted total is the 1 left after TPL-1", () => {
  assert.ok(TREE.size > 200, `only ${TREE.size} files read`);
  // TPL-F418: the cart choices moved whole into the engine; the cart dialog, which feeds them, stands in.
  assert.ok(TREE.has("src/components/Navigation/CartDialog.tsx"), "the cart dialog is in the tree read");
  const total = [...TREE.values()].reduce((n, s) => n + sidewaysScrollers(s), 0);
  assert.equal(total, 1);
  assert.equal(Object.values(FROZEN).reduce((a, b) => a + b, 0), 1);
});

test("ALLOW: the tree as it stands breaks no frozen count", () => {
  assert.deepEqual(violations(TREE, FROZEN), []);
});

const PLANTS: ReadonlyArray<[string, string]> = [
  ["class", '<div className="flex overflow-x-auto" />'],
  ["arbitrary class", '<div className="[overflow-x:auto]" />'],
  ["style object", "<div style={{ overflowX: 'auto' }} />"],
  ["CSS string", "const CSS = `.rail { overflow-x: scroll; }`;"],
  ["shorthand", "const CSS = `.rail { overflow: auto hidden; }`;"],
];

for (const [form, plant] of PLANTS) {
  test(`REFUSE: a ${form} scroller planted in the cart dialog goes red; the same text in a comment stays green`, () => {
    const file = "src/components/Navigation/CartDialog.tsx";
    const base = TREE.get(file);
    assert.ok(base, "control: the cart dialog was read");
    const planted = new Map(TREE).set(file, `${base}\n${plant}\n`);
    assert.deepEqual(violations(planted, FROZEN), [`${file}: 1 sideways scroller(s), 0 allowed`]);
    const commented = new Map(TREE).set(file, `${base}\n/* ${plant} */\n// ${plant}\n`);
    assert.deepEqual(violations(commented, FROZEN), []);
  });

  test(`REFUSE: a ${form} scroller in a NEW file goes red`, () => {
    const planted = new Map(TREE).set("src/components/NewStrip.tsx", `export const x = 1;\n${plant}\n`);
    assert.deepEqual(violations(planted, FROZEN), ["src/components/NewStrip.tsx: 1 sideways scroller(s), 0 allowed"]);
  });
}

test("ALLOW: a vertical scroller (bare overflow: auto, overflowY) is not counted", () => {
  assert.equal(sidewaysScrollers("<div style={{ overflowY: 'auto', overflow: 'auto' }} className=\"overflow-y-auto\" />"), 0);
  assert.equal(sidewaysScrollers(".list { overflow: auto; overflow-y: scroll; }"), 0);
});

test("ratchet: a file under its frozen number fails until the number is lowered", () => {
  const file = "src/app/sr/[site]/[v]/domains/page.tsx";
  assert.ok(TREE.has(file), "control: the listed file was read");
  const moved = new Map(TREE).set(file, "export default function DomainsPage() { return null; }\n");
  assert.deepEqual(violations(moved, FROZEN), [`${file}: 0, under its frozen 1; lower the number in this change`]);
  assert.deepEqual(violations(moved, { ...FROZEN, [file]: 0 }), [], "lowering the number clears it");
});
