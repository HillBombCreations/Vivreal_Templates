/**
 * T1 and T2 (site engine 1.103.4, CHIPS-15-E; vivreal-hq engine-1034 plan
 * revision 4, sections 4 and 8 TPL-1; the approved frame M4 with OQ-4 (a) and
 * OQ-13 (a), MK-1034-APPROVE-ALL): the cart's delivery days and pickup days
 * never scroll sideways. Each is the engine's category bar, a root export
 * from 1.103.4: on a phone one "Delivery day  Tue Dec 8" or "Pickup day  Tue
 * Dec 8" control that opens a sheet, in the 420 px drawer the days that fit
 * plus "More (N)".
 *
 * CartChoices.tsx is a `use client` React module the plain-Node runner cannot
 * load, so this reads its source with the comments blanked, as
 * CartChoices.pickupTime.test.ts does. What the bar draws from these props is
 * the engine's own tested behaviour; the Escape order inside the cart (B7) is
 * the engine's `CategoryBar.escape.dom.test.tsx` and walk rows W-1034-15 and
 * W-1034-16.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripComments } from "../../lib/source/stripComments.ts";

const code = stripComments(fs.readFileSync(new URL("./CartChoices.tsx", import.meta.url), "utf8"));
const dialog = stripComments(fs.readFileSync(new URL("./CartDialog.tsx", import.meta.url), "utf8"));

/** `code` from `from` up to the next `to`. */
function block(from: string, to: string): string {
  const start = code.indexOf(from);
  assert.ok(start >= 0, `expected ${from} in the cart choices`);
  const end = code.indexOf(to, start + from.length);
  assert.ok(end > start, `expected ${to} after ${from}`);
  return code.slice(start, end);
}

/** The delivery day section, up to the pickup note that follows it. */
const t1Block = () => block('{daySection.show === "days" ? (', "{noPickupTimes ? (");
/** The pickup section, up to its time select. */
const t2Block = () => block("{showPickupTimes ? (", "<select");

/** The one `<Tag ... />` in `src`, braces balanced, so a prop's `=>` or `{{ }}` never ends it early. */
function element(src: string, tag: string): string {
  const open = `<${tag}`;
  const start = src.indexOf(open);
  assert.ok(start >= 0, `expected ${open}`);
  assert.equal(src.indexOf(open, start + open.length), -1, `one ${open} here`);
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") depth -= 1;
    else if (depth === 0 && src[i] === "/" && src[i + 1] === ">") return src.slice(start, i + 2);
  }
  return assert.fail(`${open} is never closed`);
}

function count(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

test("REFUSE (T1, T2; P-no-sideways-scroll): the cart's day rows never scroll sideways or wrap tall", () => {
  assert.ok(code.includes("Pickup time"), "control: the choices file was read");
  for (const form of [/overflow-x/, /overflowX/, /flex-wrap/, /flexWrap/]) {
    assert.doesNotMatch(code, form, `the cart choices turn on ${form.source}`);
  }
});

test("REFUSE (T1): the delivery days are the engine's bar, as radios, under their own name", () => {
  const section = t1Block();
  const bar = element(section, "CategoryBar");
  assert.match(bar, /\bsemantics="radio"/);
  assert.match(bar, /\ball=\{null\}/, "no All entry: a day is a day");
  assert.match(bar, /\bvalues=\{daySection\.dates\}/, "the quote's days, as before");
  assert.match(bar, /\bactiveValue=\{deliveryOn \?\? ""\}/);
  assert.match(bar, /\bonSelect=\{onDeliveryOn\}/, "a pick goes where it went");
  assert.match(bar, /\blabelFor=\{cartDayLabel\}/, 'the product\'s day words, "Tue Dec 8"');
  assert.match(bar, /\bloading=\{disabled\}/, "no day is chosen while checkout is starting");
  assert.match(bar, /\blookSpec=\{CART_DAY_SPEC\}/);
  assert.match(bar, /\bgroupLabel=\{CHOOSE_DELIVERY_DAY\}/, "the radiogroup keeps its name");
  assert.doesNotMatch(section.replace(bar, ""), /role="radio"|<button/, "no hand-drawn day is left beside the bar");
});

test("ALLOW (T1, OQ-13 (a)): the heading is the bar's label above, so it hides only while the phone control says it", () => {
  const section = t1Block();
  const bar = element(section, "CategoryBar");
  assert.match(bar, /\blabelAbove=\{\{ text: CHOOSE_DELIVERY_DAY, className: "mb-1\.5 text-xs font-semibold text-black\/55" \}\}/);
  assert.equal(count(section, "CHOOSE_DELIVERY_DAY"), 2, "the label above and the radiogroup's name, never a second heading");
});

test("REFUSE (T2): the pickup days are the engine's bar, pressed, now with a group name", () => {
  const section = t2Block();
  const bar = element(section, "CategoryBar");
  assert.match(bar, /\bsemantics="pressed"/);
  assert.match(bar, /\ball=\{null\}/);
  assert.match(bar, /\bgroupLabel="Pickup day"/, "the day buttons had no group name");
  assert.match(bar, /\bvalues=\{days\.map\(\(d\) => d\.date\)\}/, "every day offered, as before");
  assert.match(bar, /\bactiveValue=\{activeDay\?\.date \?\? ""\}/);
  assert.match(bar, /\blabelFor=\{cartDayLabel\}/, "the same day words the inline formatter wrote");
  assert.match(bar, /\bloading=\{disabled\}/);
  assert.match(bar, /\blookSpec=\{CART_DAY_SPEC\}/);
  assert.match(bar, /\bonSelect=\{\(date\) => \{\s*setDay\(date\);\s*onPickupAt\(null\);\s*\}\}/, "a new day still clears the time");
  assert.doesNotMatch(bar, /labelAbove/, '"Pickup time" covers the day and the time, so it stays in sight');
  const heading = section.indexOf(">Pickup time</div>");
  assert.ok(heading >= 0 && heading < section.indexOf("<CategoryBar"), '"Pickup time" stays above the days');
  assert.doesNotMatch(section.replace(bar, ""), /aria-pressed|<button/, "no hand-drawn day is left beside the bar");
  assert.doesNotMatch(code, /new Intl\.DateTimeFormat/, "one day formatter, cartDayLabel");
});

test("REFUSE (S31, words-1034.md section 3): the keys, sheet titles and More's name are the approved words", () => {
  const t1 = element(t1Block(), "CategoryBar");
  const t2 = element(t2Block(), "CategoryBar");
  // The engine draws the key as the capitalised `one` ("Delivery day") and More as "More {many}".
  assert.match(t1, /\bnoun=\{\{ one: "delivery day", many: "days" \}\}/);
  assert.match(t1, /\bsheetTitle="Delivery day"/);
  assert.match(t2, /\bnoun=\{\{ one: "pickup day", many: "days" \}\}/);
  assert.match(t2, /\bsheetTitle="Pickup day"/);
  // "More delivery days" and "More pickup days" are not approved words.
  assert.doesNotMatch(code, /(delivery|pickup) days/i);
});

test("REFUSE (B7): neither the cart nor its choices handle Escape; the bar closes its own sheet or list first", () => {
  assert.ok(dialog.includes("<Dialog.Content"), "control: the cart dialog was read");
  assert.match('if (e.key === "Escape") close();', /["'`]Escape["'`]/, "control: the key check is caught when written");
  for (const [name, src] of [["CartDialog.tsx", dialog], ["CartChoices.tsx", code]] as const) {
    assert.doesNotMatch(src, /:popover-open/, `${name} selects an open list`);
    assert.doesNotMatch(src, /onEscapeKeyDown/, `${name} handles the cart's Escape`);
    assert.doesNotMatch(src, /["'`]Escape["'`]/, `${name} reads the Escape key`);
  }
});

/** The look spec, from its declaration through its closing brace at the start of a line. */
function spec(): string {
  const start = code.indexOf("const CART_DAY_SPEC: CategoryBarLookSpec = {");
  assert.ok(start >= 0, "the cart's day look is one spec");
  const end = code.indexOf("\n};", start);
  assert.ok(end > start, "the spec is closed");
  return code.slice(start, end + 3);
}

function classes(src: string, key: string): string[] {
  const m = src.match(new RegExp(`${key}: "([^"]*)"`));
  assert.ok(m, `the spec sets ${key} as one literal`);
  return m[1].split(/\s+/).filter(Boolean);
}

test("ALLOW (the look, M4): the days keep the cart's day button, More is drawn as a day, the phone control as the ZIP box", () => {
  const s = spec();
  const at = code.indexOf("const CART_DAY_SPEC");
  assert.equal(code[at - 1], "\n", "declared at the top level: one identity, so the bar measures once");
  assert.ok(at < code.indexOf("export default function CartChoices"), "outside the component");
  assert.doesNotMatch(s, /\$\{/, "full literal classes, so Tailwind sees each one");

  const day = ["h-9", "shrink-0", "cursor-pointer", "whitespace-nowrap", "rounded-lg", "border", "px-2.5", "text-xs", "font-semibold", "disabled:opacity-60"];
  const option = classes(s, "className");
  for (const c of day) assert.ok(option.includes(c), `a day has ${c}`);
  assert.match(s, /style: o\.chosen \? \{ borderColor: "var\(--primary,#365b99\)" \} : \{ borderColor: "rgba\(0,0,0,0\.1\)" \}/, "the chosen day's rule, as before");
  assert.match(s, /content: o\.label/);

  const more = classes(s, "moreClassName");
  for (const c of [...day, "border-black/10", "items-center", "gap-1"]) assert.ok(more.includes(c), `More has ${c}`);

  const control = classes(s, "controlClassName");
  for (const c of ["cursor-pointer", "rounded-xl", "border", "border-black/10", "bg-white!", "px-3!", "text-sm", "disabled:opacity-60"]) {
    assert.ok(control.includes(c), `the phone control has ${c}`);
  }
});

test("ALLOW (server fit): the spec's metrics are the widths its classes draw", () => {
  const m = spec().match(/metrics: \{ font: (\d+), tracking: ([\d.]+), glyph: ([\d.]+), uppercase: (true|false), inline: (\d+), gap: (\d+) \}/);
  assert.ok(m, "the metrics are written as numbers");
  const [, font, tracking, glyph, uppercase, inline, gap] = m;
  const option = classes(spec(), "className");
  assert.ok(option.includes("text-xs") && Number(font) === 12, "text-xs is 12 px");
  assert.equal(Number(tracking), 0, "no letter spacing class");
  assert.equal(uppercase, "false");
  assert.ok(option.includes("px-2.5") && option.includes("border") && Number(inline) === 11, "10 px padding plus a 1 px rule a side");
  assert.equal(Number(gap), 6, "the row's 6 px between days, as gap-1.5 drew it");
  assert.ok(Number(glyph) >= 0.6, "a wide glyph, so the estimate shows fewer days, never more");
});
