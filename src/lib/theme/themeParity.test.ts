import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { themeTokenStyle, resolveMonoFamily, THEME_TOKEN_KEYS } from '@hillbombcreations/site-renderer/theme';
// BRAND-FALLBACK (renderer 1.103.3): a namespace import, so an engine without
// the helper fails group (v) on its own assertions rather than the file failing to load.
import * as rendererTheme from '@hillbombcreations/site-renderer/theme';
import { resolveThemeTokens } from '@hillbombcreations/site-renderer/contrast';
// F676 (release D, scope-part-C.md F676 note 1): the engine's own chip and price
// ink functions, by path (not a public export). Group (iv) is judged against
// what they give on THIS site's colours, not against any hex colour.
import { brandTextTokens, chipTokenStyle, CUTOUT_CARD_FALLBACK } from '../../../node_modules/@hillbombcreations/site-renderer/dist/contrast/pairings/chips.js';
import { parseColor } from '../../../node_modules/@hillbombcreations/site-renderer/dist/contrast/color.js';
import { createHash } from 'node:crypto';
// Engine 1.106.0 (CONTRAST-GUARD): the root properties the builder newly derives, from the engine's own helpers.
import { CHIP_INK_PROPERTIES, contrastGuardTokens } from '../../testSupport/contrastGuardTokens.ts';

/**
 * Owner find 3, gate G-T step 6: the parity run for the theme builder.
 *
 * OLD: Templates' `themeVarStyle` as it stood at d484a89 (server render), then
 * the `Providers` effect's string loop after load (every string field of
 * siteData as `--<key>`, then `--accent-readable`), both copied verbatim below.
 * NEW: the renderer's `themeTokenStyle`, which the layout server-renders and
 * the narrowed `Providers` stamps again (wiring pinned by themeStamp.test.ts).
 *
 * The expectation is the design's, exactly (owner-finds-2026-10-27.md, Find 3,
 * Pre-publish gate step 6):
 *  - server render identical on every site except (i) a Type pack mono with no
 *    kit `font-mono` gains `--font-mono` = resolveMonoFamily, and (ii) a key
 *    newly on the whitelist gains `--<key>` with EXACTLY the value the old loop
 *    stamped after load;
 *  - after load, every property something reads is identical (group (i)'s new
 *    `--font-mono` is the one stated delta, since applying the pack's face is
 *    the point of BLOCK 4);
 *  - a property that disappears must have no reader. The reader search is the
 *    whole token `--<key>` anywhere (`var(--k)`, Tailwind `bg-(--k)` and
 *    `[--k]`, a quoted `'--k'`) over Templates `src` and the installed
 *    renderer, comments stripped. Review-2 found no dynamic `var(--${...})`
 *    reader in either, which is what makes a literal search sound.
 *
 *
 * Renderer 1.95.0 (studio contrast guard; next release 2026-12, plan 11.2 and
 * 3.T) adds group (iii), the owner-approved corrections
 * (`vivreal-hq` `docs/projects/next-release-2026-12/contrast-fleet-list.md`,
 * approved 2026-11-02): the two root tokens the contrast module corrects,
 * `--text-secondary` (muted text) and `--accent-readable` (brand colour as link
 * text), may change, and ONLY to the value `resolveThemeTokens` reports as
 * shown to visitors (`mutedShown`, `accentReadable`). Any other change, or a
 * correction to any other value, is still a violation, and the fleet run pins
 * the exact set of corrected sites below. A key the old loop CLEARED after
 * load is never group (iii): that control still reports.
 *
 * Renderer 1.102.1 (release C chips, the owner's report of 2026-11-21; plan
 * D4-7, fleet diff D-33 shown to the owners, GO-C-REN1021) adds group (iv):
 * four root properties the renderer DERIVES, `--inverse-readable`,
 * `--accent-on-white`, `--brand-text-readable` and `--brand-text-readable-alt`,
 * each emitted only where a chip's or the card price's default pair fails
 * (the renderer's `contrast/pairings/chips`). They are new on the root: a gain
 * is group (iv) only when the old writers had no value for that property at
 * all (no server value and no after-load stamp) and the value is a hex colour,
 * and the fleet run pins the exact set of sites below. A changed value, a
 * property outside the four, or a non-colour value is still a violation.
 *
 * Renderer 1.103.3 (BRAND-FALLBACK, release D; vivreal-hq
 * `design/brand-fallback/design.md`, T4; look approved by the owners,
 * BRAND-FALLBACK-LOOK-APPROVED) adds group (v), the derived border: a site
 * that stores no border now gains `--border`, a 25% tint of its accent, else
 * its main colour, else that made readable, else its text colour, the first
 * that clears 1.2:1 on its page. A gain is group (v) only when the site stores
 * no non-blank `border` and the value equals the engine's own exported
 * `brandFallbackBorder` for this site's colours; the fleet run pins the exact
 * 25 rows of `mockups/fleet-default-lines.txt` (Blackbird Hall's the readable
 * brand colour). A stored border is still emitted as stored (group (ii)).
 *
 * Engine 1.106.0 (CONTRAST-GUARD, release E; `design-contrast-guard.md` 6.1, the
 * engine's sample diff approved with the publish GO, ENGINE-1060-ADMIN-MERGE)
 * adds group (vi): the root properties the builder newly derives from four of
 * the engine's helpers (`src/testSupport/contrastGuardTokens.ts` names them:
 * the hover label, brand line, demo frame, brand on a dark band and the
 * secondary's inks where each pair fails; the quiet and on-tint brand words;
 * the focus indicator's two tones; each ground's ink, muted ink and link). A
 * gain is group (vi) only when the old writers had no value for that property
 * at all and the value is exactly what those helpers give for this site; the
 * fleet run pins the count per property and a digest of every row. One
 * value the old writers set may change, by the engine's SAMPLE-DIFF-FIX: a
 * site storing neither `text-primary` nor `surface` draws its derived muted
 * text at 62% of the default text instead of 55% (4.48 to 1 on white before),
 * and only that exact pair of values counts. No fixture site stores neither,
 * so the fleet run has no such row; any other change is still a violation.
 *
 * Fleet data: `__fixtures__/fleetThemeSettings.json`, built by
 * `scripts/theme-parity-fixture.mjs` from the Client API responses the gate
 * G-R run fetched on 2026-10-27. Set THEME_PARITY_FIXTURE to run a fresh build.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const RENDERER = path.join(REPO, 'node_modules/@hillbombcreations/site-renderer');

type Site = Record<string, unknown>;
type Style = Record<string, string>;

/* ── OLD, verbatim from d484a89 ──────────────────────────────────────────────
 * src/lib/theme/themeVarStyle.ts, src/lib/theme/readableAccent.ts
 * (readableAccentOnWhite) and src/components/Providers/index.tsx:39-50. */

const LEGACY_THEME_TOKEN_KEYS = [
  'primary',
  'secondary',
  'hover',
  'surface',
  'surface-alt',
  'text-primary',
  'text-secondary',
  'text-inverse',
  'contact-button-radius',
  'contact-button-case',
  'contact-button-tracking',
  'font-mono',
] as const;

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
function srgbRelativeLuminance(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function colorLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbRelativeLuminance(r) + 0.7152 * srgbRelativeLuminance(g) + 0.0722 * srgbRelativeLuminance(b);
}
function wcagContrast(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}
function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
function legacyReadableAccentOnWhite(accent: string | undefined): string | null {
  const rgb = accent ? parseHex(accent) : null;
  if (!rgb) return null;
  let [r, g, b] = rgb;
  for (let i = 0; i < 12; i += 1) {
    if (wcagContrast(1, colorLuminance(r, g, b)) >= 4.5) return toHex(r, g, b);
    r *= 0.85;
    g *= 0.85;
    b *= 0.85;
  }
  return '#111111';
}

function legacyThemeVarStyle(siteData: Site): Style {
  const style: Style = {};
  for (const key of LEGACY_THEME_TOKEN_KEYS) {
    const v = siteData[key];
    if (typeof v === 'string' && v.trim() !== '') style[`--${key}`] = v;
  }
  const readable = legacyReadableAccentOnWhite(style['--primary']);
  if (readable) style['--accent-readable'] = readable;
  if (!style['--text-secondary']) {
    const textPrimary = style['--text-primary'] ?? '#1c1c1c';
    const surface = style['--surface'] ?? '#ffffff';
    style['--text-secondary'] = `color-mix(in oklab, ${textPrimary} 55%, ${surface})`;
  }
  return style;
}

/** The setProperty calls the old Providers effect made, in order. */
function legacyProvidersStamps(siteData: Site): Array<[string, string]> {
  const stamps: Array<[string, string]> = [];
  if (siteData?.primary) {
    for (const [key, value] of Object.entries(siteData)) {
      if (typeof value === 'string') stamps.push([`--${key}`, value]);
    }
    const readable = legacyReadableAccentOnWhite(siteData.primary as string);
    if (readable) stamps.push(['--accent-readable', readable]);
  }
  return stamps;
}

/* ── NEW ──────────────────────────────────────────────────────────────────── */

function newServerRender(siteData: Site): Style {
  return (themeTokenStyle(siteData) ?? {}) as Style; // custom properties are plain string entries
}

/** The setProperty calls the narrowed Providers effect makes (themeStamp.test.ts pins the source). */
function newProvidersStamps(siteData: Site, build: (siteData: Site) => Style): Array<[string, string]> {
  if (!siteData?.primary) return [];
  return Object.entries(build(siteData)).map(([property, value]) => [property, String(value)]);
}

/** <html> after load: the server-rendered style, then each setProperty ('' removes, as CSSOM does). */
function afterLoad(server: Style, stamps: Array<[string, string]>): Style {
  const root: Style = { ...server };
  for (const [property, value] of stamps) {
    if (value === '') delete root[property];
    else root[property] = value;
  }
  return root;
}

/* ── the reader search ────────────────────────────────────────────────────── */

function listFiles(dir: string, keep: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== '__fixtures__') listFiles(full, keep, out);
    } else if (keep(full)) out.push(full);
  }
  return out;
}

/** Block comments and whole-line `//` comments out, so a docblock naming `--favicon` is not a reader. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function loadReaderCorpus(): { templates: string[]; renderer: string[] } {
  const templatesFiles = listFiles(path.join(REPO, 'src'), (f) => /\.(ts|tsx|css|js|mjs)$/.test(f) && !/\.test\.(ts|tsx|mjs)$/.test(f));
  const rendererFiles = [
    ...listFiles(path.join(RENDERER, 'dist'), (f) => f.endsWith('.js')),
    ...listFiles(path.join(RENDERER, 'styles'), (f) => f.endsWith('.css')),
  ];
  const read = (files: string[]) => files.map((f) => stripComments(fs.readFileSync(f, 'utf8')));
  return { templates: read(templatesFiles), renderer: read(rendererFiles) };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeHasReader(corpus: string[]): (property: string) => boolean {
  const cache = new Map<string, boolean>();
  return (property) => {
    const hit = cache.get(property);
    if (hit !== undefined) return hit;
    // A whole token, not only `var(--k`: Tailwind reads a custom property as
    // `bg-(--k)` or `[--k]`, and a JS reader names it in a string. Bounded by
    // anything that cannot continue a custom-property name, so `--k` never
    // matches `--k-start` or `--xk`.
    const name = escapeRegExp(property);
    const pattern = new RegExp(`(?<![A-Za-z0-9_-])${name}(?![A-Za-z0-9_-])`);
    const found = corpus.some((source) => pattern.test(source));
    cache.set(property, found);
    return found;
  };
}

/* ── the check, one site ──────────────────────────────────────────────────── */

type SiteResult = {
  groupI: string[];
  groupII: Array<[string, string]>;
  /** Group (iii): [property, before, after], an approved contrast correction. */
  groupIII: Array<[string, string, string]>;
  /** Group (iv): [property, value], a release C chip or price ink the old writers never set. */
  groupIV: Array<[string, string]>;
  /** Group (v): [property, value], the derived border of a site that stores none (BRAND-FALLBACK). */
  groupV: Array<[string, string]>;
  /** Group (vi): [property, value], a root property engine 1.106.0 newly derives (CONTRAST-GUARD). */
  groupVI: Array<[string, string]>;
  dropped: string[];
  violations: string[];
};


const NEW_KEYS = THEME_TOKEN_KEYS.filter((key) => !(LEGACY_THEME_TOKEN_KEYS as readonly string[]).includes(key));

type ResolvedTheme = ReturnType<typeof resolveThemeTokens>;
/** The engine's own BRAND-FALLBACK helper (1.103.3), or undefined on an engine without it. */
const brandFallbackBorder = (rendererTheme as Record<string, unknown>).brandFallbackBorder as ((theme: ResolvedTheme) => string) | undefined; // a namespace import, read by name
/** The engine's line for a site with no brand colour, which Templates' root must equal (T2). */
const NEUTRAL_BORDER = (rendererTheme as Record<string, unknown>).NEUTRAL_BORDER as string | undefined; // the same namespace import

/** `build` is injectable only so the controls below can prove a wrong builder is caught. */
function checkSite(siteData: Site, hasReader: (property: string) => boolean, build: (siteData: Site) => Style = newServerRender): SiteResult {
  const result: SiteResult = { groupI: [], groupII: [], groupIII: [], groupIV: [], groupV: [], groupVI: [], dropped: [], violations: [] };
  const oldServer = legacyThemeVarStyle(siteData);
  const newServer = build(siteData);
  const oldStamps = legacyProvidersStamps(siteData);
  const oldLoopValue = new Map(oldStamps);
  const kitMono = siteData['font-mono'];
  const isGroupI = (property: string) =>
    property === '--font-mono' &&
    !(typeof kitMono === 'string' && kitMono.trim() !== '') &&
    newServer[property] === resolveMonoFamily(siteData);
  const resolved = resolveThemeTokens(siteData);
  const corrected: Record<string, string> = { '--text-secondary': resolved.mutedShown, '--accent-readable': resolved.accentReadable };
  const isGroupIII = (property: string, after: string | undefined) => after !== undefined && corrected[property] === after;
  // The inks the engine derives for this site's colours, the same calls and guards
  // as `themeTokenStyle` (dist/theme/themeTokenStyle.js), from the server render's own primary.
  const engineInks: Record<string, string> = {};
  const primary = newServer['--primary'];
  if (primary !== undefined) Object.assign(engineInks, chipTokenStyle(primary, newServer['--text-inverse']));
  if (primary !== undefined && parseColor(primary)) {
    Object.assign(engineInks, brandTextTokens(resolved.primary, resolved.surface, resolved.stored['surface-alt'] ? resolved.surfaceAlt : undefined, resolved.text, CUTOUT_CARD_FALLBACK));
  }
  const isGroupIV = (property: string, before: string | undefined, after: string | undefined) =>
    before === undefined &&
    !oldLoopValue.has(property) &&
    (CHIP_INK_PROPERTIES as readonly string[]).includes(property) &&
    after !== undefined &&
    engineInks[property] === after;
  // Group (v): the derived border, only for a site that stores none, and only the engine's own value.
  const storesBorder = typeof siteData.border === 'string' && siteData.border.trim() !== '';
  const isGroupV = (property: string, after: string | undefined) =>
    property === '--border' && !storesBorder && after !== undefined && typeof brandFallbackBorder === 'function' && brandFallbackBorder(resolved) === after;
  // Group (vi): a property the old writers never had, with exactly the value the engine's 1.106.0 helpers give.
  const additions = contrastGuardTokens(siteData);
  const storesNeither = !(typeof siteData['text-primary'] === 'string' && siteData['text-primary'].trim()) && !(typeof siteData.surface === 'string' && siteData.surface.trim());
  const isMutedNoPair = (property: string, before: string | undefined, after: string | undefined) =>
    property === '--text-secondary' &&
    storesNeither &&
    before === 'color-mix(in oklab, #1c1c1c 55%, #ffffff)' &&
    after === 'color-mix(in oklab, #1c1c1c 62%, #ffffff)';
  const isGroupVI = (property: string, before: string | undefined, after: string | undefined) =>
    before === undefined &&
    !oldLoopValue.has(property) &&
    !(CHIP_INK_PROPERTIES as readonly string[]).includes(property) &&
    after !== undefined &&
    additions[property] === after;

  for (const property of new Set([...Object.keys(oldServer), ...Object.keys(newServer)])) {
    const before = oldServer[property];
    const after = newServer[property];
    if (before === after) continue;
    if (before !== undefined && isGroupIII(property, after)) {
      result.groupIII.push([property, before, after]);
    } else if (isMutedNoPair(property, before, after)) {
      result.groupVI.push([property, after as string]); // isMutedNoPair holds only for the one defined value
    } else if (before !== undefined) {
      result.violations.push(`server render: ${property} ${JSON.stringify(before)} became ${JSON.stringify(after)}`);
    } else if (isGroupIV(property, before, after)) {
      result.groupIV.push([property, after]);
    } else if (isGroupI(property)) {
      result.groupI.push(after);
    } else if (isGroupV(property, after)) {
      result.groupV.push([property, after]);
    } else if (isGroupVI(property, before, after)) {
      result.groupVI.push([property, after as string]); // isGroupVI holds only for a defined value
    } else if ((NEW_KEYS as readonly string[]).includes(property.slice(2))) {
      if (oldLoopValue.get(property) === after) result.groupII.push([property, after]);
      else result.violations.push(`server render: ${property} gained ${JSON.stringify(after)}, the old loop stamped ${JSON.stringify(oldLoopValue.get(property))}`);
    } else {
      result.violations.push(`server render: ${property} gained ${JSON.stringify(after)}, outside groups (i) and (ii)`);
    }
  }

  const oldRoot = afterLoad(oldServer, oldStamps);
  const newRoot = afterLoad(newServer, newProvidersStamps(siteData, build));
  for (const property of new Set([...Object.keys(oldRoot), ...Object.keys(newRoot)])) {
    const before = oldRoot[property];
    const after = newRoot[property];
    if (before === after) continue;
    if (after === undefined) {
      result.dropped.push(property);
      if (hasReader(property)) result.violations.push(`after load: ${property} dropped, and something reads it`);
    } else if (before === undefined && isGroupI(property)) {
      continue;
    } else if (before !== undefined && isGroupIII(property, after)) {
      continue;
    } else if (isMutedNoPair(property, before, after)) {
      continue;
    } else if (isGroupIV(property, before, after)) {
      continue;
    } else if (before === undefined && isGroupV(property, after)) {
      continue;
    } else if (isGroupVI(property, before, after)) {
      continue;
    } else if (hasReader(property)) {
      result.violations.push(`after load: ${property} ${JSON.stringify(before)} became ${JSON.stringify(after)}`);
    }
  }
  return result;
}

/* ── the fleet ────────────────────────────────────────────────────────────── */

type Fixture = { sites: Array<{ id: string; siteData: Site }>; notFetched: string[] };

function loadFixture(): { fixture: Fixture; source: string } {
  const source = process.env.THEME_PARITY_FIXTURE || path.join(HERE, '__fixtures__/fleetThemeSettings.json');
  return { fixture: JSON.parse(fs.readFileSync(source, 'utf8')) as Fixture, source }; // shape written by scripts/theme-parity-fixture.mjs
}

const corpus = loadReaderCorpus();
const hasReader = makeHasReader([...corpus.templates, ...corpus.renderer]);

test('the reader search reads both trees and finds readers it must find', () => {
  assert.ok(corpus.templates.length > 100, `only ${corpus.templates.length} Templates files read`);
  assert.ok(corpus.renderer.length > 100, `only ${corpus.renderer.length} renderer files read`);
  for (const property of ['--primary', '--surface-alt', '--border', '--accent-readable', '--font-mono', '--contact-button-radius']) {
    assert.ok(hasReader(property), `${property} has no reader; the search is blind`);
  }
});

test('ALLOW: the reader search catches every reader form, Tailwind included', () => {
  for (const source of ['color: var(--x-probe);', 'color: var( --x-probe , red);', 'className="bg-(--x-probe)"', "className='text-[--x-probe]'", "getPropertyValue('--x-probe')"]) {
    assert.equal(makeHasReader([source])('--x-probe'), true, source);
  }
});

test('REFUSE: the reader search does not count a longer or prefixed name, or a comment', () => {
  for (const source of ['var(--x-probe-start)', 'var(--xx-probe)', 'bg-(--x-probe2)', 'a--x-probe']) {
    assert.equal(makeHasReader([source])('--x-probe'), false, source);
  }
  assert.equal(makeHasReader([stripComments('/* reads var(--x-probe) */\n// var(--x-probe)\nconst a = 1;')])('--x-probe'), false);
});

test('every stored string key with a reader is on the builder whitelist', () => {
  const { fixture } = loadFixture();
  const missing = new Set<string>();
  for (const { siteData } of fixture.sites) {
    for (const [key, value] of Object.entries(siteData)) {
      if (typeof value === 'string' && hasReader(`--${key}`) && !(THEME_TOKEN_KEYS as readonly string[]).includes(key)) missing.add(key);
    }
  }
  assert.deepEqual([...missing], []);
});

test('G-T step 6: old writers against the renderer builder, over every fetched site', (t) => {
  const { fixture, source } = loadFixture();
  assert.ok(fixture.sites.length >= 26, `${source}: ${fixture.sites.length} sites; the G-R fetch had 26`);
  assert.ok(fixture.sites.every(({ siteData }) => typeof siteData.primary === 'string'), 'a site with no primary; the fixture did not parse as site settings');

  const violations: string[] = [];
  const groupI: string[] = [];
  const groupII: string[] = [];
  const groupIII: string[] = [];
  const groupIV: string[] = [];
  const groupV: string[] = [];
  const groupVI: string[] = [];
  const dropped = new Map<string, number>();
  for (const { id, siteData } of fixture.sites) {
    const r = checkSite(siteData, hasReader);
    for (const v of r.violations) violations.push(`${id}: ${v}`);
    for (const [property, value] of r.groupV) groupV.push(`${id}: ${property} ${value}`);
    for (const [property, value] of r.groupVI) groupVI.push(`${id}: ${property} ${value}`);
    for (const mono of r.groupI) groupI.push(`${id}: --font-mono ${mono}`);
    for (const [property, value] of r.groupII) groupII.push(`${id}: ${property} ${value}`);
    for (const [property, before, after] of r.groupIII) groupIII.push(`${id}: ${property} ${before} -> ${after}`);
    for (const [property, value] of r.groupIV) groupIV.push(`${id}: ${property} ${value}`);
    for (const property of r.dropped) dropped.set(property, (dropped.get(property) ?? 0) + 1);
  }

  t.diagnostic(`fixture ${path.relative(REPO, source)}: ${fixture.sites.length} sites; no settings for ${fixture.notFetched.join(', ') || 'none'}`);
  t.diagnostic(`group (i), pack mono gains --font-mono: ${groupI.length}${groupI.length ? `: ${groupI.join('; ')}` : ''}`);
  t.diagnostic(`group (ii), newly whitelisted key gains its old after-load value: ${groupII.length}${groupII.length ? `: ${groupII.join('; ')}` : ''}`);
  t.diagnostic(`dropped after load, no reader: ${[...dropped].sort().map(([p, n]) => `${p} (${n})`).join(', ')}`);
  t.diagnostic(`group (iii), approved contrast correction: ${groupIII.length}`);
  t.diagnostic(`group (iv), release C chip and price ink: ${groupIV.length}`);
  t.diagnostic(`group (v), BRAND-FALLBACK derived border: ${groupV.length}`);
  t.diagnostic(`group (vi), engine 1.106.0 CONTRAST-GUARD root properties: ${groupVI.length}: ${groupVI.join('; ')}`);
  assert.deepEqual(violations, []);
  // Every row is a root-token row of the approved list (fixture of 2026-10-27,
  // names redacted, matched by stored colours): the warm light gray site,
  // the three see-through dark brown sites (globaldropsupply, Marlowe & Kept,
  // QA scratch-2), Blackbird Hall's link text, and the two starting-template
  // sites (Urbanapparel, Visa and Migration Ltd). A new row here is a colour
  // change the owner has not seen: STOP and show it (plan RB-TG).
  assert.deepEqual(groupIII, [
    '6abbc9a32f8f56089eebf644: --text-secondary #8d8681 -> #77706c',
    '6abbcd7d8e8e28f586e28b33: --text-secondary rgba(58,48,45,0.62) -> #746b68',
    '6abf2e0604c8fdb7032a2105: --accent-readable #16213e -> #858b9a',
    '6acac947003526380bb8e960: --text-secondary rgba(58,48,45,0.62) -> #746b68',
    '6ad2755e8cd83f003a3ecc97: --text-secondary rgba(58,48,45,0.62) -> #746b68',
    '6ad905fbadc0e8de121991a2: --text-secondary color-mix(in oklab, #1c1c1c 55%, #ffffff) -> #747474',
    '6ad9d07b27baf29bffdf80d4: --text-secondary color-mix(in oklab, #1c1c1c 55%, #ffffff) -> #747474',
  ]);
  // Renderer 1.102.1 (plan D4-7): the chip and price inks the renderer derives
  // on this fixture, read at the 1.102.1 pin. A new row here is a colour change
  // the owners have not seen: STOP and show it, as for group (iii).
  assert.deepEqual(groupIV, [
    '6abbc9a32f8f56089eebf644: --inverse-readable #111111',
    '6abbc9a32f8f56089eebf644: --accent-on-white #93683a',
    '6abbc9a32f8f56089eebf644: --brand-text-readable #3f3a37',
    '6abbcba13caf19fbc13f5609: --brand-text-readable-alt #ffffff',
    '6abbccc32f8f56089eebf884: --brand-text-readable-alt #ffffff',
    '6abbce338e8e28f586e28bac: --brand-text-readable-alt #ffffff',
    '6abf2e0604c8fdb7032a2105: --brand-text-readable #f4f5f8',
    '6abf2e1004c8fdb7032a211b: --brand-text-readable-alt #ffffff',
    '6ad5c08f3d418c99a8b8141b: --brand-text-readable-alt #ffffff',
  ]);
  // BRAND-FALLBACK (renderer 1.103.3, design T4): the 25 rows of
  // `design/brand-fallback/mockups/fleet-default-lines.txt`, each the 25% tint
  // of the colour that row names, owner-approved through the design
  // (BRAND-FALLBACK-LOOK-APPROVED). Blackbird Hall (6abf2e06...) steps to its
  // readable brand colour #858b9a. The one site storing a border (68bfac78...,
  // Doug's Kitchen) keeps it and is not here. A new or changed row is a line
  // colour the owners have not seen: STOP and show it.
  assert.deepEqual(groupV, [
    '6900a3f732b0727413c502b7: --border rgba(74, 111, 184, 0.25)',
    '6a8d1146a4e1b46a9083e668: --border rgba(0, 18, 51, 0.25)',
    '6a970dc72d516b82acd56107: --border rgba(111, 143, 138, 0.25)',
    '6aa1b1a896bf3f53d9beeaea: --border rgba(0, 18, 51, 0.25)',
    '6abbc536164a79d0b51fcf48: --border rgba(58, 49, 46, 0.25)',
    '6abbc6f398ed4c767c0b1456: --border rgba(0, 0, 150, 0.25)',
    '6abbc9a32f8f56089eebf644: --border rgba(63, 58, 55, 0.25)',
    '6abbca2b2f8f56089eebf6f5: --border rgba(91, 107, 74, 0.25)',
    '6abbcba13caf19fbc13f5609: --border rgba(22, 96, 90, 0.25)',
    '6abbccc32f8f56089eebf884: --border rgba(55, 48, 42, 0.25)',
    '6abbcd7d8e8e28f586e28b33: --border rgba(244, 115, 152, 0.25)',
    '6abbce338e8e28f586e28bac: --border rgba(199, 115, 172, 0.25)',
    '6abe6af21018752e7b06f723: --border rgba(165, 17, 122, 0.25)',
    '6abe6b021018752e7b06f73b: --border rgba(31, 64, 51, 0.25)',
    '6abe6b0e1018752e7b06f74c: --border rgba(16, 80, 200, 0.25)',
    '6abf2e0604c8fdb7032a2105: --border rgba(133, 139, 154, 0.25)',
    '6abf2e1004c8fdb7032a211b: --border rgba(11, 11, 11, 0.25)',
    '6abf2e1b04c8fdb7032a212c: --border rgba(52, 52, 52, 0.25)',
    '6acac947003526380bb8e960: --border rgba(244, 115, 152, 0.25)',
    '6ace83d512dcdf05def4dcea: --border rgba(16, 80, 200, 0.25)',
    '6ad2755e8cd83f003a3ecc97: --border rgba(244, 115, 152, 0.25)',
    '6ad5c08f3d418c99a8b8141b: --border rgba(199, 115, 172, 0.25)',
    '6ad905fbadc0e8de121991a2: --border rgba(104, 132, 179, 0.25)',
    '6ad9d07b27baf29bffdf80d4: --border rgba(104, 132, 179, 0.25)',
    '6adb31f95537a00f6013166d: --border rgba(165, 17, 122, 0.25)',
  ]);
  // Engine 1.106.0 (CONTRAST-GUARD): the root properties the builder newly derives on this fixture, each the value
  // the engine's own helpers give (checkSite judges every row). The count per property and a digest of the sorted
  // rows (the full list is the diagnostic above) are pinned: a new or changed row is a colour the engine's approved
  // sample diff did not show, so STOP and show it.
  //
  // Engine 1.111.0 (the accessibility batch) adds four more on every site, the muted words on a pale tint of the
  // site's own colours. They are counted apart, and the four older rows it moved are named (`MOVED_1111`) and read back
  // as they were, so the 1.106.0 digest still holds for every other row.
  const isTint = (row: string) => TINT_1111_PROPERTIES.includes(row.split(' ')[1]);
  const tints = groupVI.filter(isTint);
  assert.deepEqual(Object.keys(MOVED_1111).filter((row) => !groupVI.includes(row)), [], 'a named row is not drawn');
  const rows1106 = groupVI.filter((row) => !isTint(row)).map((row) => MOVED_1111[row] ?? row);
  assert.equal(tints.length, TINT_1111_PROPERTIES.length * fixture.sites.length, 'every site gains each of the four');
  const tintDigest = createHash('sha256').update([...tints].sort().join('\n')).digest('hex');
  t.diagnostic(`engine 1.111.0 muted words on a tint, digest: ${tintDigest}`);
  assert.equal(tintDigest, TINT_1111_DIGEST);
  const perProperty: Record<string, number> = {};
  for (const row of rows1106) {
    const property = row.split(' ')[1];
    perProperty[property] = (perProperty[property] ?? 0) + 1;
  }
  t.diagnostic(`group (vi) per property: ${JSON.stringify(perProperty)}`);
  const digest = createHash('sha256').update([...rows1106].sort().join('\n')).digest('hex');
  t.diagnostic(`group (vi) digest: ${digest}`);
  assert.deepEqual(perProperty, GROUP_VI_PER_PROPERTY);
  assert.equal(digest, GROUP_VI_DIGEST);
});

/** Engine 1.111.0's four new root colours: the muted words where their ground is a pale tint of a site colour. */
const TINT_1111_PROPERTIES = ['--vr-muted-tint-surface', '--vr-muted-tint-alt', '--vr-muted-tint', '--vr-muted-wash'];
const TINT_1111_DIGEST = '6e7d80bb6ce0043dee6d8f4fd00f7c0bc03fa230369fc5d09c8ce1522d521ad6';

/**
 * The 1.106.0 rows engine 1.111.0 moved, now -> before: words on the second surface of three sites. Meridian
 * Aesthetics, a demo; Urbanapparel and Visa and Migration Ltd, which store no second surface, so theirs is the pale
 * tint the engine paints in its place.
 */
const MOVED_1111: Record<string, string> = {
  '6abbcba13caf19fbc13f5609: --vr-ink-alt #9ba09f': '6abbcba13caf19fbc13f5609: --vr-ink-alt #898f8e',
  '6abbcba13caf19fbc13f5609: --vr-muted-alt #888f8d': '6abbcba13caf19fbc13f5609: --vr-muted-alt #898f8e',
  '6ad905fbadc0e8de121991a2: --vr-muted-alt #636363': '6ad905fbadc0e8de121991a2: --vr-muted-alt #707070',
  '6ad9d07b27baf29bffdf80d4: --vr-muted-alt #636363': '6ad9d07b27baf29bffdf80d4: --vr-muted-alt #707070',
};

/** Group (vi) on the fixture at engine 1.106.0: rows per property. */
const GROUP_VI_PER_PROPERTY: Record<string, number> = {
  '--vr-demo-frame': 18,
  '--brand-text-on-tint': 4,
  '--brand-text-quiet': 23,
  '--vr-focus-ink': 26,
  '--vr-focus-halo': 26,
  '--vr-ink-surface': 26,
  '--vr-muted-surface': 26,
  '--vr-ink-alt': 26,
  '--vr-muted-alt': 26,
  '--vr-link-surface': 26,
  '--vr-link-alt': 26,
  '--secondary-text-readable': 9,
  '--secondary-label-readable': 8,
  '--accent-on-dark-readable': 6,
  '--inverse-readable-hover': 7,
  '--outline-readable': 2,
};
/** Group (vi) on the fixture at engine 1.106.0: sha256 of the sorted rows joined by newlines. */
const GROUP_VI_DIGEST = 'cae26c0fd275f5cb887787381c7d15ab2a12594a194dbd3e770bb180a9a94542';

/* ── the check is not blind ───────────────────────────────────────────────── */

test('control: a pack mono is group (i), not a violation', () => {
  const r = checkSite({ primary: '#1f3a5f', typography: { monoFamily: "'JetBrains Mono', ui-monospace, monospace" } }, hasReader);
  assert.deepEqual(r.groupI, ["'JetBrains Mono', ui-monospace, monospace"]);
  assert.deepEqual(r.violations, []);
});

test('control: a stored border is group (ii) with the loop value, and a dropped favicon has no reader', () => {
  const r = checkSite({ primary: '#1f3a5f', border: '#e4e4e7', favicon: 'data:x', chrome: 'dark' }, hasReader);
  assert.deepEqual(r.groupII, [['--border', '#e4e4e7']]);
  assert.ok(r.dropped.includes('--favicon') && r.dropped.includes('--chrome'), JSON.stringify(r.dropped));
  assert.deepEqual(r.violations, []);
});

test('REFUSE control: a border the old loop never stamped (no primary) is reported', () => {
  // The old loop ran only when a primary was stored, so it never stamped this
  // border: the server render gains a value the site never had, and so does <html>.
  const r = checkSite({ border: '#e4e4e7' }, hasReader);
  assert.deepEqual(r.violations, [
    'server render: --border gained "#e4e4e7", the old loop stamped undefined',
    'after load: --border undefined became "#e4e4e7"',
  ]);
});

test('REFUSE control: a dropped key that something reads is reported', () => {
  const readsProbe = (property: string) => property === '--x-probe' || hasReader(property);
  const r = checkSite({ primary: '#1f3a5f', 'x-probe': 'red' }, readsProbe);
  assert.deepEqual(r.violations, ['after load: --x-probe dropped, and something reads it']);
});

test('REFUSE control: a builder that changes a stored value is reported, on the server render and after load', () => {
  const wrong = (site: Site): Style => ({ ...newServerRender(site), '--surface-alt': '#000000' });
  const r = checkSite({ primary: '#1f3a5f', 'surface-alt': '#eeeff0' }, hasReader, wrong);
  assert.deepEqual(r.violations, [
    'server render: --surface-alt "#eeeff0" became "#000000"',
    'after load: --surface-alt "#eeeff0" became "#000000"',
  ]);
});

test('REFUSE control: a blank stored reader key, which the old loop used to clear after load, is reported', () => {
  // The old loop stamped '' and so REMOVED the derived --text-secondary after
  // load; the builder keeps it. Any fleet site storing a blank reader key would
  // surface here rather than pass silently.
  const r = checkSite({ primary: '#1f3a5f', 'text-secondary': '' }, hasReader);
  assert.equal(r.violations.length, 1, JSON.stringify(r));
  // Renderer 1.95.0: the kept value is the corrected muted ink, no longer the
  // raw color-mix, so the match stops at the opening quote. Still exactly one
  // violation, on the same property, for the same reason.
  assert.match(r.violations[0], /^after load: --text-secondary undefined became "/);
});

// Engine 1.106.0: a site storing neither text colour nor surface draws the 62% muted text (group (vi)), so the
// group (iii) controls store their white surface, which keeps the 1.95.0 correction path.
const MUTED_SITE = { primary: '#1f3a5f', surface: '#ffffff' };

test('ALLOW control (iii): a default palette whose muted text the contrast module corrects is group (iii)', () => {
  const r = checkSite(MUTED_SITE, hasReader);
  assert.deepEqual(r.groupIII, [['--text-secondary', 'color-mix(in oklab, #1c1c1c 55%, #ffffff)', resolveThemeTokens(MUTED_SITE).mutedShown]]);
  assert.deepEqual(r.violations, []);
});

test('REFUSE control (iii): a muted text the contrast module did not choose is reported', () => {
  const wrong = (site: Site): Style => ({ ...newServerRender(site), '--text-secondary': '#000000' });
  const r = checkSite(MUTED_SITE, hasReader, wrong);
  assert.deepEqual(r.groupIII, []);
  assert.deepEqual(r.violations, [
    'server render: --text-secondary "color-mix(in oklab, #1c1c1c 55%, #ffffff)" became "#000000"',
    'after load: --text-secondary "color-mix(in oklab, #1c1c1c 55%, #ffffff)" became "#000000"',
  ]);
});

test('ALLOW control (iv): a pale brand colour whose chips and price fail gains the chip inks as group (iv)', () => {
  const r = checkSite({ primary: '#f5e6a8' }, hasReader);
  assert.deepEqual(r.groupIV, [
    ['--inverse-readable', '#111111'],
    ['--accent-on-white', '#6d664b'],
    ['--brand-text-readable', '#1c1c1c'],
  ]);
  assert.deepEqual(r.violations, []);
});

test('REFUSE control (iv): a chip ink the old loop stamped from a stored key is reported, not group (iv)', () => {
  const r = checkSite({ primary: '#f5e6a8', 'brand-text-readable': '#123456' }, hasReader);
  assert.ok(!r.groupIV.some(([property]) => property === '--brand-text-readable'), JSON.stringify(r.groupIV));
  assert.deepEqual(r.violations, [
    'server render: --brand-text-readable gained "#1c1c1c", outside groups (i) and (ii)',
    'after load: --brand-text-readable "#123456" became "#1c1c1c"',
  ]);
});

test('REFUSE control (iv), F676: a chip ink that is a hex colour but not the one the engine derives for this site is reported', () => {
  const wrong = (site: Site): Style => ({ ...newServerRender(site), '--inverse-readable': '#123456' });
  const r = checkSite({ primary: '#f5e6a8' }, hasReader, wrong);
  assert.ok(!r.groupIV.some(([property]) => property === '--inverse-readable'), JSON.stringify(r.groupIV));
  assert.ok(r.violations.some((v) => v.startsWith('server render: --inverse-readable gained "#123456"')), JSON.stringify(r.violations));
});

test('REFUSE control (iv): a chip ink that is not a hex colour, or a property outside the four, is reported', () => {
  const wrong = (site: Site): Style => ({ ...newServerRender(site), '--brand-text-readable': 'var(--primary)', '--x-chip-probe': '#000000' });
  const r = checkSite({ primary: '#1f3a5f' }, (property) => property === '--x-chip-probe' || hasReader(property), wrong);
  assert.deepEqual(r.groupIV, []);
  assert.deepEqual(r.violations, [
    'server render: --brand-text-readable gained "var(--primary)", outside groups (i) and (ii)',
    'server render: --x-chip-probe gained "#000000", outside groups (i) and (ii)',
    'after load: --brand-text-readable undefined became "var(--primary)"',
    'after load: --x-chip-probe undefined became "#000000"',
  ]);
});

/* ── group (v), BRAND-FALLBACK derived border (renderer 1.103.3, design T4) ── */

test('ALLOW control (v): a site storing no border gains the 25% accent tint the engine helper gives, as group (v)', () => {
  assert.equal(typeof brandFallbackBorder, 'function', 'the engine exports brandFallbackBorder');
  const site = { primary: '#1f3a5f', secondary: '#4A6FB8' };
  const r = checkSite(site, hasReader);
  assert.deepEqual(r.groupV, [['--border', 'rgba(74, 111, 184, 0.25)']]);
  assert.equal(r.groupV[0]?.[1], brandFallbackBorder?.(resolveThemeTokens(site)), 'the value is the helper\'s, not a restated one');
  assert.deepEqual(r.violations, []);
});

test('REFUSE control (v): a derived border the engine helper did not give, or one over a stored border, is reported', () => {
  const wrongTint = (site: Site): Style => ({ ...newServerRender(site), '--border': 'rgba(0, 0, 0, 0.08)' });
  const r = checkSite({ primary: '#1f3a5f', secondary: '#4A6FB8' }, hasReader, wrongTint);
  assert.deepEqual(r.groupV, []);
  assert.deepEqual(r.violations, [
    'server render: --border gained "rgba(0, 0, 0, 0.08)", the old loop stamped undefined',
    'after load: --border undefined became "rgba(0, 0, 0, 0.08)"',
  ]);
  // A stored border replaced by the derived one: never group (v).
  const overStored = (site: Site): Style => ({ ...newServerRender(site), '--border': 'rgba(74, 111, 184, 0.25)' });
  const s = checkSite({ primary: '#1f3a5f', secondary: '#4A6FB8', border: '#e4e4e7' }, hasReader, overStored);
  assert.deepEqual(s.groupV, []);
  assert.ok(s.violations.some((v) => v.startsWith('server render: --border gained "rgba(74, 111, 184, 0.25)"')), JSON.stringify(s.violations));
});

test('T2, T3: the root line is the engine\'s NEUTRAL_BORDER, and the bare border rule reads var(--border)', () => {
  assert.equal(NEUTRAL_BORDER, 'color-mix(in srgb, currentColor 15%, transparent)', 'the engine exports the neutral line');
  const css = fs.readFileSync(path.join(REPO, 'src/styles/globals.css'), 'utf8');
  const root = /:root\s*\{[^}]*?--border:\s*([^;]+);/.exec(css);
  assert.equal(root?.[1].trim(), NEUTRAL_BORDER, 'globals.css --border equals the engine\'s line for a site with no brand colour');
  assert.match(css, /\*\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?border-color:\s*var\(--border\);\s*\}/, 'the bare border rule reads the colour itself');
  assert.doesNotMatch(css, /hsl\(var\(--border\)\)/, 'never the HSL-triplet form');
  // Control: a site with no brand colour gets that same neutral line from the builder.
  assert.equal((themeTokenStyle({ surface: '#ffffff' }) as Style)['--border'], NEUTRAL_BORDER);
});

/* ── group (vi), engine 1.106.0 CONTRAST-GUARD root properties ───────────── */

test('ALLOW control (vi): a site gains the 1.106.0 root properties as group (vi), each the engine helpers\' value', () => {
  const site = { primary: '#1f3a5f' };
  const r = checkSite(site, hasReader);
  const expected = contrastGuardTokens(site);
  assert.ok(Object.keys(expected).length >= 8, `the helpers gave ${Object.keys(expected).length} properties; this control proves nothing`);
  for (const [property, value] of Object.entries(expected)) {
    assert.ok(r.groupVI.some(([p, v]) => p === property && v === value), `${property} ${value} is not group (vi): ${JSON.stringify(r.groupVI)}`);
  }
  // SAMPLE-DIFF-FIX: this site stores neither text colour nor surface, so its derived muted text is the 62% mix.
  assert.ok(r.groupVI.some(([p, v]) => p === '--text-secondary' && v === 'color-mix(in oklab, #1c1c1c 62%, #ffffff)'), JSON.stringify(r.groupVI));
  assert.deepEqual(r.violations, []);
});

test('REFUSE control (vi): a 1.106.0 property the engine helpers did not give is reported', () => {
  const wrong = (site: Site): Style => ({ ...newServerRender(site), '--vr-focus-ink': '#123456' });
  const r = checkSite({ primary: '#1f3a5f' }, hasReader, wrong);
  assert.ok(!r.groupVI.some(([property]) => property === '--vr-focus-ink'), JSON.stringify(r.groupVI));
  assert.ok(r.violations.includes('server render: --vr-focus-ink gained "#123456", outside groups (i) and (ii)'), JSON.stringify(r.violations));
});

test('REFUSE control (vi): a 1.106.0 property the old loop stamped from a stored key is reported, not group (vi)', () => {
  const r = checkSite({ primary: '#1f3a5f', 'vr-focus-ink': '#abcdef' }, hasReader);
  assert.ok(!r.groupVI.some(([property]) => property === '--vr-focus-ink'), JSON.stringify(r.groupVI));
  assert.ok(r.violations.some((v) => v.startsWith('server render: --vr-focus-ink gained')), JSON.stringify(r.violations));
});

test('REFUSE control (vi): a muted text moved anywhere but the 62% mix, or on a site storing a surface, is reported', () => {
  const seventy = (site: Site): Style => ({ ...newServerRender(site), '--text-secondary': 'color-mix(in oklab, #1c1c1c 70%, #ffffff)' });
  const r = checkSite({ primary: '#1f3a5f' }, hasReader, seventy);
  assert.ok(r.violations.includes('server render: --text-secondary "color-mix(in oklab, #1c1c1c 55%, #ffffff)" became "color-mix(in oklab, #1c1c1c 70%, #ffffff)"'), JSON.stringify(r.violations));
  const sixtyTwo = (site: Site): Style => ({ ...newServerRender(site), '--text-secondary': 'color-mix(in oklab, #1c1c1c 62%, #ffffff)' });
  const s = checkSite(MUTED_SITE, hasReader, sixtyTwo);
  assert.ok(!s.groupVI.some(([property]) => property === '--text-secondary'), JSON.stringify(s.groupVI));
  assert.ok(s.violations.some((v) => v.startsWith('server render: --text-secondary')), JSON.stringify(s.violations));
});
