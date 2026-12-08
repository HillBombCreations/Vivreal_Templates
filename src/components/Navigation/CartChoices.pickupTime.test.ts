/**
 * F428 (plan-release-B 4.5, T-428; owner 2026-11-17T01:17:25Z): the cart's
 * "Pick a time" box keeps the native list, because the phone's own picker is
 * the right control for up to about 48 times, but its closed box is drawn to
 * match the ZIP box: no browser default bar, a chevron of its own, and the
 * placeholder muted until a time is picked.
 *
 * TPL-F418: the cart's choices moved whole into the engine (`CartChoices`,
 * REN-F418); Templates' mapper (src/lib/cart/cartWindow.ts) gives them their
 * props. So this reads the engine's choices as drawn from the mapper's props,
 * with no time picked and with one picked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readCartSettings } from "../../lib/cart/cartSettings.ts";
import { cartWindowChoices, type CartChoicesInput } from "../../lib/cart/cartWindow.ts";
import { choicesInput, classTokens, drawCart, renderCartChoices } from "../../testSupport/cartWindowRender.ts";

/** The cart panel's own text colour, which each option sets back. */
const CART_TEXT = "text-[var(--text-primary,#0b1220)]";
const MUTED = "text-black/50";
const PICKED = "2026-11-17T15:00:00.000Z";
const SETTINGS = readCartSettings({ pickup: { on: true } });
const DAYS = [
  { date: "2026-11-17", times: [{ start: PICKED, label: "9:00 AM" }, { start: "2026-11-17T16:00:00.000Z", label: "10:00 AM" }] },
] as unknown as CartChoicesInput["pickupDays"]; // the fields the engine's picker reads

const pickup = (pickupAt: string | null, over: Partial<CartChoicesInput> = {}) =>
  renderCartChoices(cartWindowChoices(choicesInput({ settings: SETTINGS, choices: ["pickup", "delivery"], kind: "pickup", pickupDays: DAYS, pickupAt, ...over })));

/** The one select, from its opening tag through its closing one. */
function selectBlock(html: string): string {
  assert.equal(html.split("<select").length - 1, 1, "one select in the cart choices");
  const start = html.indexOf("<select");
  return html.slice(start, html.indexOf("</select>", start) + "</select>".length);
}

const selectOpening = (html: string) => selectBlock(html).slice(0, selectBlock(html).indexOf(">") + 1);
const selectClasses = async (pickupAt: string | null) => classTokens(selectOpening(await pickup(pickupAt)));

/** The ZIP box's classes, with Delivery chosen. */
async function zipClasses(): Promise<string[]> {
  const html = await renderCartChoices(cartWindowChoices(choicesInput({ settings: SETTINGS, choices: ["pickup", "delivery"], kind: "delivery" })));
  const tag = /<input[^>]*aria-label="Your ZIP"[^>]*>/.exec(html)?.[0];
  assert.ok(tag, "the ZIP box is drawn");
  return classTokens(tag);
}

test("REFUSE (F428): the closed box draws no browser default bar", async () => {
  assert.ok((await selectClasses(null)).includes("appearance-none"), "appearance-none on the select");
  assert.ok((await selectClasses(PICKED)).includes("appearance-none"), "and still once a time is picked");
});

test("REFUSE (F428): the closed box has the ZIP box's height, border, radius, focus ring and disabled look", async () => {
  const zip = await zipClasses();
  // Control: the ZIP box is read, and carries the look being copied.
  for (const look of ["h-10", "rounded-xl", "border-black/10", "focus:border-black/25", "disabled:opacity-60"]) {
    assert.ok(zip.includes(look), `control: the ZIP box has ${look}`);
  }
  // flex-1 sits it beside its button; px-3 becomes pl-3 plus room for the chevron.
  const layoutOnly = new Set(["flex-1", "px-3"]);
  const select = await selectClasses(null);
  for (const look of zip.filter((c) => !layoutOnly.has(c))) {
    assert.ok(select.includes(look), `the select has the ZIP box's ${look}`);
  }
  assert.ok(select.includes("pl-3"), "the same left padding as the ZIP box");
  const right = select.map((c) => c.match(/^pr-(\d+)$/)).find(Boolean);
  // right-3 plus a 4-wide chevron ends 7 in from the edge, so a long time stays clear of it.
  assert.ok(right && Number(right[1]) >= 8, "right padding leaves room for the chevron");
});

test("REFUSE (F428): a chevron is drawn in the box, hidden from screen readers and the pointer", async () => {
  const html = await pickup(null);
  const selectAt = html.indexOf("<select");
  const wrapper = html.slice(html.lastIndexOf("<div", selectAt), selectAt);
  assert.match(wrapper, /class="[^"]*\brelative\b[^"]*"/, "the select sits in a box the chevron is placed against");
  const selectEnd = html.indexOf("</select>");
  const chevronAt = html.indexOf("<svg", selectEnd);
  assert.ok(chevronAt > selectEnd && chevronAt < html.indexOf("</div>", selectEnd), "the chevron is inside that box");
  const chevron = html.slice(chevronAt, html.indexOf(">", chevronAt) + 1);
  assert.match(chevron, /aria-hidden="true"/);
  const chevronClasses = classTokens(chevron);
  for (const c of ["lucide-chevron-down", "pointer-events-none", "absolute"]) assert.ok(chevronClasses.includes(c), `the chevron has ${c}`);
  // Visibly disabled with the select it sits on.
  assert.ok((await selectClasses(null)).includes("peer"), "the select is the chevron's peer");
  assert.ok(chevronClasses.some((c) => c.startsWith("peer-disabled:")), "the chevron dims with a disabled select");
});

test('REFUSE (F428): "Pick a time" is muted until a time is picked, and the open list is not', async () => {
  assert.ok((await selectClasses(null)).includes(MUTED), "muted while no time is picked");
  assert.ok(!(await selectClasses(PICKED)).includes(MUTED), "the cart's text colour once a time is picked");
  const options = selectBlock(await pickup(null)).match(/<option\b[^>]*>/g) ?? [];
  assert.equal(options.length, 3, "the placeholder and the day's two times");
  for (const option of options) assert.ok(option.includes(CART_TEXT), `the option sets the cart's text colour back: ${option}`);
  assert.ok((await drawCart()).includes(CART_TEXT), "that is the cart panel's own text colour");
});

test("ALLOW (F428): the words, the label and what a pick does are unchanged", async () => {
  const html = await pickup(PICKED);
  const opening = selectOpening(html);
  assert.match(opening, /aria-label="Pickup time"/, "the label is kept");
  const block = selectBlock(html);
  assert.match(block, /<option value=""[^>]*>Pick a time<\/option>/);
  assert.match(block, new RegExp(`<option value="${PICKED}"[^>]*selected=""[^>]*>9:00 AM</option>`), "the picked time is the one selected");
  assert.match(block, /<option value="2026-11-17T16:00:00\.000Z"[^>]*>10:00 AM<\/option>/);
  assert.match(html, /<div class="mt-1\.5 text-xs font-semibold">Pickup [^<]+<\/div>/, "the chosen time is said back");
  assert.doesNotMatch(await pickup(null), /class="mt-1\.5 text-xs font-semibold">Pickup /, "control: nothing said before a pick");
  assert.match(selectOpening(await pickup(null, { disabled: true })), /\bdisabled=""/, "no time is picked while checkout is starting");
  // F429 part 2 (release C): a day with no times is never offered (`pickupDaysOffered`, cartSettings.test.ts).
  assert.equal(html.indexOf("No pickup times this day"), -1, "no empty day is drawn to explain");
});

test("ALLOW (F428): the box keeps the site's font, as the ZIP box does", async () => {
  // Tailwind's base styles give every select and input `font: inherit`; a
  // font class on either would override the site's font.
  const setsFont = (c: string) => /^(font-(sans|serif|mono)|font-\[|\[font)/.test(c);
  assert.equal((await selectClasses(null)).filter(setsFont).length, 0);
  assert.equal((await zipClasses()).filter(setsFont).length, 0);
  const css = fs.readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");
  assert.ok(css.includes('@import "tailwindcss";'), "the base styles are loaded");
});
