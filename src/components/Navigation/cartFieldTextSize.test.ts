/**
 * F432 (release C; the Templates half, the renderer's rides 1.102.0): every
 * form field in the cart is 16 px on a phone. A phone browser zooms the page
 * into any field whose text is under 16 px when it is tapped, and the cart
 * then sits off screen until the shopper pinches back. At the `md` width and
 * up the fields keep their 14 px, as the renderer's own fields do
 * (`text-base md:text-sm`).
 *
 * TPL-F418: the cart is the engine's window, drawn from Templates' mapper
 * (src/lib/cart/cartWindow.ts), so this reads the fields of that window as the
 * engine draws it, in the two cart states that between them hold every field:
 * Delivery chosen (a question's answer, the promo code, the ZIP, the note) and
 * Pickup chosen with a time to pick (the pickup time).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cartWindowChoices, type CartChoicesInput } from "../../lib/cart/cartWindow.ts";
import { readCartSettings } from "../../lib/cart/cartSettings.ts";
import { classTokens, choicesInput, drawCart } from "../../testSupport/cartWindowRender.ts";

const SETTINGS = readCartSettings({ note: { on: true, label: "A note for the shop" }, pickup: { on: true } });
const PICKUP_DAYS = [{ date: "2026-12-10", times: [{ start: "2026-12-10T16:00:00.000Z", label: "10:00 AM" }] }] as unknown as CartChoicesInput["pickupDays"]; // the fields the engine's picker reads

/** The cart drawn with one Square question, the promo box and the choices for `kind`. */
function cartWith(kind: "delivery" | "pickup"): Promise<string> {
  return drawCart({
    settings: SETTINGS,
    showsPromo: true,
    questions: [{ productId: "cookies", question: "Which cookies go in your box?", required: true, maxLength: 255 }],
    choices: cartWindowChoices(choicesInput({ settings: SETTINGS, choices: ["pickup", "delivery"], kind, pickupDays: PICKUP_DAYS })),
  });
}

/** Every input, select and textarea in the drawing, with its class tokens; a tick box takes no typing. */
function fields(html: string): Array<{ tag: string; name: string; tokens: string[] }> {
  const out: Array<{ tag: string; name: string; tokens: string[] }> = [];
  for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
    if (/type="(checkbox|radio)"/.test(m[0])) continue;
    // The words a person gets come first: engine 1.112.0 gives the promo box an id drawn by React, which is no name.
    const name = ["aria-label", "placeholder", "id"].map((a) => new RegExp(` ${a}="([^"]*)"`).exec(m[0])?.[1]).find(Boolean) ?? "";
    out.push({ tag: m[1], name, tokens: classTokens(m[0]) });
  }
  return out;
}

/** The field's text size below the `md` width: its unprefixed `text-<size>` token. */
const SIZES = ["text-xs", "text-sm", "text-base", "text-lg", "text-xl"];
const phoneSize = (tokens: string[]) => tokens.find((t) => SIZES.includes(t));

async function cartFields() {
  return [...fields(await cartWith("delivery")), ...fields(await cartWith("pickup")).filter((f) => f.tag === "select")];
}

test("CONTROL: the drawing holds the cart's fields (a question's answer, ZIP, note, promo code, pickup time)", async () => {
  assert.deepEqual((await cartFields()).map((f) => `${f.tag}:${f.name}`), [
    "input:Your answer",
    "input:Your ZIP",
    "textarea:vr-cart-note",
    "input:Enter code",
    "select:Pickup time",
  ]);
  assert.equal(phoneSize(["h-10", "text-sm", "md:text-base"]), "text-sm", "the scan reads the unprefixed size");
});

test("ALLOW (F432): every cart field is 16 px on a phone and 14 px from the md width up", async () => {
  for (const f of await cartFields()) {
    assert.equal(phoneSize(f.tokens), "text-base", `${f.tag} ${f.name}`);
    assert.ok(f.tokens.includes("md:text-sm"), `${f.tag} ${f.name} keeps 14 px at md and up`);
  }
});

test("REFUSE (F432): no cart field is under 16 px on a phone", async () => {
  for (const f of await cartFields()) {
    const size = phoneSize(f.tokens);
    assert.ok(size !== "text-xs" && size !== "text-sm", `${f.tag} ${f.name} is ${size} on a phone, so tapping it zooms the page`);
    assert.ok(size !== undefined, `${f.tag} ${f.name} names its size`);
  }
});
