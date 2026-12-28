/**
 * T1 and T2 (site engine 1.103.4, CHIPS-15-E; vivreal-hq engine-1034 plan
 * revision 4, sections 4 and 8 TPL-1; the approved frame M4 with OQ-4 (a) and
 * OQ-13 (a), MK-1034-APPROVE-ALL): the cart's delivery days and pickup days
 * never scroll sideways. Each is the engine's category bar: on a phone one
 * "Delivery day  Tue Dec 8" or "Pickup day  Tue Dec 8" control that opens a
 * sheet, in the 420 px drawer the days that fit plus "More (N)".
 *
 * TPL-F418: the cart's choices moved whole into the engine (`CartChoices`,
 * REN-F418, with Templates' `CART_DAY_SPEC` verbatim); Templates' mapper
 * (src/lib/cart/cartWindow.ts) gives them their props. So this reads the
 * engine's choices as drawn from the mapper's props, and the engine's dist
 * source for the look spec. The Escape order inside the cart (B7) is the
 * engine's `CategoryBar.escape.dom.test.tsx` and walk rows W-1034-15 and W-1034-16.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripComments } from "../../lib/source/stripComments.ts";
import { cartDayLabel, CHOOSE_DELIVERY_DAY, readCartSettings, readDeliveryQuote } from "../../lib/cart/cartSettings.ts";
import { cartWindowChoices, type CartChoicesInput } from "../../lib/cart/cartWindow.ts";
import { CART_LINE, CART_MUTED_LABEL, choicesInput, classTokens, engineSource, escapeRegExp, renderCartChoices } from "../../testSupport/cartWindowRender.ts";

const dialog = stripComments(fs.readFileSync(new URL("./CartDialog.tsx", import.meta.url), "utf8"));
const windowCode = stripComments(fs.readFileSync(new URL("../../lib/cart/cartWindow.ts", import.meta.url), "utf8"));
const engineChoices = engineSource("chrome/CartChoices.js");

const DAYS = ["2026-12-08", "2026-12-10"];
const SETTINGS = readCartSettings({ deliveryDay: { on: true }, pickup: { on: true } });
const QUOTE = readDeliveryQuote({ delivery: { inArea: true, status: "in-area", feeCents: 500, words: "We deliver to 85004. Delivery $5.", deliveryDates: DAYS } });
const PICKUP_DAYS = DAYS.map((date) => ({ date, times: [{ start: `${date}T16:00:00.000Z`, label: "10:00 AM" }] })) as unknown as CartChoicesInput["pickupDays"]; // the fields the engine's picker reads

const deliveryDays = (over: Partial<CartChoicesInput> = {}) =>
  renderCartChoices(cartWindowChoices(choicesInput({ settings: SETTINGS, choices: ["pickup", "delivery"], kind: "delivery", zip: "85004", delivery: QUOTE, deliveryOn: DAYS[1], ...over })));
const pickupDays = (over: Partial<CartChoicesInput> = {}) =>
  renderCartChoices(cartWindowChoices(choicesInput({ settings: SETTINGS, choices: ["pickup", "delivery"], kind: "pickup", pickupDays: PICKUP_DAYS, ...over })));

/** The opening tags of the bar's day buttons in `html`. */
const dayButtons = (html: string) => html.match(/<button[^>]*data-cb-entry="\d+"[^>]*>/g) ?? [];

test("REFUSE (T1, T2; P-no-sideways-scroll): the cart's day rows never scroll sideways or wrap tall", async () => {
  for (const html of [await deliveryDays(), await pickupDays()]) {
    assert.ok(html.includes("data-cb-row"), "control: a bar was drawn");
    assert.doesNotMatch(html, /overflow-x:\s*(auto|scroll)|overflow-x-(auto|scroll)/, "a row scrolls sideways");
    assert.doesNotMatch(html, /flex-wrap:\s*wrap|\bflex-wrap\b(?!:)/, "a row wraps tall");
    assert.match(html, /data-cb-row=""[^>]*flex-wrap:nowrap/, "the row is one line");
  }
});

test("REFUSE (T1): the delivery days are the engine's bar, as radios, under their own name", async () => {
  assert.match(windowCode, /\{ show: "days", dates: daySection\.dates, labelFor: cartDayLabel, chosen: input\.deliveryOn, onChoose: input\.onDeliveryOn \}/, "the quote's days, the product's words, the pick where it went");
  const html = await deliveryDays();
  assert.match(html, new RegExp(`role="radiogroup" aria-label="${CHOOSE_DELIVERY_DAY}"`), "the radiogroup keeps its name");
  const days = dayButtons(html);
  assert.equal(days.length, DAYS.length, "a day is a day: no All entry");
  assert.ok(days.every((d) => /role="radio"/.test(d)));
  assert.match(html, new RegExp(`aria-checked="true"[^>]*>${cartDayLabel(DAYS[1])}<`), "the picked day is checked");
  assert.ok(!days.some((d) => /\bdisabled=""|\baria-disabled=/.test(d)), "control: days are live");
  // Engine 1.112.0: a button that is off for a moment says so (`aria-disabled`) and keeps the keyboard's place, where
  // `disabled` dropped it; `offButton` holds the press back.
  const starting = dayButtons(await deliveryDays({ disabled: true }));
  assert.equal(starting.length, DAYS.length);
  assert.ok(starting.every((d) => /\baria-disabled="true"/.test(d)), "no day is chosen while checkout is starting");
  assert.match(engineSource("lib/offButton.js"), /return off \? \{ 'aria-disabled': true, onClick: \(e\) => e\.preventDefault\(\) \} : \{ onClick: press \};/, "an off button never passes its press on");
});

test("ALLOW (T1, OQ-13 (a)): the heading is the bar's label above, so it hides only while the phone control says it", async () => {
  const html = await deliveryDays();
  // Engine 1.106.0 (4fafe24): the cart's inks come from the site's surface tokens, so the label's colour class is the
  // muted mix of the site's text; the rest of the class and the words are as before.
  const label = `mb-1.5 text-xs font-semibold ${CART_MUTED_LABEL}`;
  assert.match(html, new RegExp(`class="${escapeRegExp(label)}"[^>]*>${CHOOSE_DELIVERY_DAY}<`), "the label above");
  assert.match(engineChoices, new RegExp(`labelAbove: \\{ text: CART_CHOOSE_DELIVERY_DAY, className: '${escapeRegExp(label)}' \\}`));
});

test("REFUSE (T2): the pickup days are the engine's bar, pressed, with a group name", async () => {
  const html = await pickupDays();
  assert.match(html, /role="group" aria-label="Pickup day"/, "the day buttons have a group name");
  const days = dayButtons(html);
  assert.equal(days.length, PICKUP_DAYS.length, "every day offered, as before");
  assert.ok(days.every((d) => /aria-pressed="(true|false)"/.test(d)));
  assert.match(html, new RegExp(`aria-pressed="true"[^>]*>${cartDayLabel(DAYS[0])}<`), "the first day is the one shown");
  const heading = html.indexOf(">Pickup time</div>");
  assert.ok(heading >= 0 && heading < html.indexOf("data-cb-row"), '"Pickup time" stays above the days');
  assert.match(engineChoices, /onSelect: \(date\) => \{\s*setDay\(date\);\s*onPickupAt\?\.\(null\);\s*\}/, "a new day still clears the time");
  assert.match(windowCode, /dayLabelFor: cartDayLabel,/, "the same day words");
});

test("REFUSE (S31, words-1034.md section 3): the keys, sheet titles and More's name are the approved words", async () => {
  const delivery = await deliveryDays();
  const pickup = await pickupDays();
  assert.match(delivery, /data-cb-sheet="" aria-label="Delivery day"/);
  assert.match(pickup, /data-cb-sheet="" aria-label="Pickup day"/);
  assert.match(pickup, /aria-label="More days"/);
  // "More delivery days" and "More pickup days" are not approved words.
  for (const html of [delivery, pickup]) assert.doesNotMatch(html, /(delivery|pickup) days/i);
});

test("REFUSE (B7): Templates' cart handles no Escape; the engine's window owns the shell, the bar closes its own sheet first", () => {
  assert.ok(dialog.includes("<EngineCartDialog"), "control: the cart dialog was read");
  assert.match('if (e.key === "Escape") close();', /["'`]Escape["'`]/, "control: the key check is caught when written");
  assert.doesNotMatch(dialog, /:popover-open/, "CartDialog.tsx selects an open list");
  assert.doesNotMatch(dialog, /onEscapeKeyDown/, "CartDialog.tsx handles the cart's Escape");
  assert.doesNotMatch(dialog, /["'`]Escape["'`]/, "CartDialog.tsx reads the Escape key");
  assert.doesNotMatch(engineChoices, /["'`]Escape["'`]/, "the engine's choices read the Escape key");
  // Engine 1.112.0: one list of open windows reads the key (lib/escapeLayers), and the shell joins it.
  assert.match(engineSource("lib/escapeLayers.js"), /["'`]Escape["'`]/, "control: the engine's list of open windows is where Escape is read");
  assert.match(engineSource("chrome/dialogShell.js"), /openLayer\(layer\)/, "control: the cart's shell is on that list");
});

test("ALLOW (the look, M4): the days keep the cart's day button, More is drawn as a day, the phone control as the ZIP box", async () => {
  const html = await pickupDays();
  const day = ["h-9", "shrink-0", "cursor-pointer", "whitespace-nowrap", "rounded-lg", "border", "px-2.5", "text-xs", "font-semibold", "aria-disabled:opacity-60"];
  for (const tag of dayButtons(html)) {
    const option = classTokens(tag);
    for (const c of day) assert.ok(option.includes(c), `a day has ${c}`);
  }
  // Engine 1.106.0 (4fafe24): the chosen day's rule is the brand line made readable where it fails
  // (`--outline-readable`, else the brand colour), the others a 10% mix of the site's text; the cart's
  // fixed black line and white ground take the site's text and surface.
  // Engine 1.112.0 draws the chosen day's line once more inside its edge, so the choice is seen without its colour.
  assert.match(
    html,
    /aria-pressed="true"[^>]*style="border-color:var\(--outline-readable, var\(--primary,\\?#365b99\)\);box-shadow:inset 0 0 0 1px var\(--outline-readable, var\(--primary,\\?#365b99\)\)"/,
    "the chosen day's rule, the brand line",
  );
  assert.match(html, /aria-pressed="false"[^>]*style="border-color:color-mix\(in srgb, var\(--text-primary\) 10%, transparent\)"/);
  const more = classTokens(/<button[^>]*data-cb-more=""[^>]*>/.exec(html)?.[0] ?? "");
  for (const c of [...day, CART_LINE, "items-center", "gap-1"]) assert.ok(more.includes(c), `More has ${c}`);
  const control = classTokens(/<button[^>]*data-cb-control=""[^>]*>/.exec(html)?.[0] ?? "");
  for (const c of ["cursor-pointer", "rounded-xl", "border", CART_LINE, "bg-[var(--surface,#fff)]!", "px-3!", "text-sm", "aria-disabled:opacity-60"]) {
    assert.ok(control.includes(c), `the phone control has ${c}`);
  }
});

test("ALLOW (server fit): the spec's metrics are the widths its classes draw", async () => {
  const m = engineChoices.match(/metrics: \{ font: (\d+), tracking: ([\d.]+), glyph: ([\d.]+), uppercase: (true|false), inline: (\d+), gap: (\d+) \}/);
  assert.ok(m, "the metrics are written as numbers");
  const [, font, tracking, glyph, uppercase, inline, gap] = m;
  const option = classTokens(dayButtons(await pickupDays())[0] ?? "");
  assert.ok(option.includes("text-xs") && Number(font) === 12, "text-xs is 12 px");
  assert.equal(Number(tracking), 0, "no letter spacing class");
  assert.equal(uppercase, "false");
  assert.ok(option.includes("px-2.5") && option.includes("border") && Number(inline) === 11, "10 px padding plus a 1 px rule a side");
  assert.equal(Number(gap), 6, "the row's 6 px between days, as gap-1.5 drew it");
  assert.ok(Number(glyph) >= 0.6, "a wide glyph, so the estimate shows fewer days, never more");
});
