/**
 * Review pass 2 B3 (Templates #233): the trimmed related entry draws exactly what
 * the whole entry draws. Renders the INSTALLED engine's own `DetailRelated` (the
 * component `DetailPageTemplate` uses for the row) with `renderToStaticMarkup`,
 * in both layouts the row uses (`cards`, and `offer-tiles` on a Vitrine shop),
 * once from the whole entries and once from `trimRelatedEntry`'s, and requires
 * identical markup. So a field the layouts read that the trim drops, today or
 * after an engine bump, fails here.
 *
 * The control proves the comparison can go red: removing one field the layouts
 * read (planted, per field) changes the markup.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as detailItems from "./detailItems.ts";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const React = require("react") as typeof import("react");
// Cast: react-dom's server entry, typed loosely (only the string is read).
const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (el: unknown) => string };
const DIST = new URL("../../../node_modules/@hillbombcreations/site-renderer/dist/", import.meta.url);
// Cast: a plain-JS dist module; its default export is the row component.
const DetailRelated = ((await import(new URL("DetailPage/DetailRelated.js", DIST).href)) as { default: unknown }).default;

type Entry = Record<string, unknown> & { raw?: Record<string, unknown> };

const HEAVY = { gallery: Array.from({ length: 6 }, (_, k) => `https://media.vivreal.io/g${k}.jpg?Signature=${"S".repeat(150)}`), body: "y".repeat(3000), default_price: { Small: "price_s", Large: "price_l" } };

/** A menu item with art-directed images, sizes, tags, an excerpt, a crop and a sale. */
const menuItems: Entry[] = [0, 1, 2].map((i) => ({
  id: `m${i}`,
  title: `Sourdough ${i}`,
  // A rich description with a link: cards draw the plain excerpt arm (raw.excerpt wins).
  description: `<p>A long-proved loaf, number ${i}. <a href="/story">Our story</a></p>`,
  href: `/menu/sourdough-${i}`,
  price: "$12.00",
  imageUrl: `https://media.vivreal.io/m${i}.jpg`,
  imageSrcSet: `https://media.vivreal.io/m${i}-640.jpg 640w, https://media.vivreal.io/m${i}-1280.jpg 1280w`,
  imageSizes: "(max-width: 600px) 100vw, 33vw",
  artDirectedSources: [{ media: "(max-width: 600px)", srcSet: `https://media.vivreal.io/m${i}-tall.jpg 600w`, src: `https://media.vivreal.io/m${i}-tall.jpg` }],
  tags: ["vegan", "rye", "seeded"],
  source: "collection",
  category: "bread",
  raw: { title: `Sourdough ${i}`, price: "$12.00", excerpt: `Short excerpt ${i}`, imageAspect: "square", imageFit: "contain", imageFocus: "top", salePercent: 10, saleStart: "2026-01-01", saleEnd: "2099-01-01", saleName: "Spring", ...HEAVY },
}));

/** Team-style cards: role, bio, location facts. */
const teamItems: Entry[] = [0, 1].map((i) => ({
  id: `t${i}`, name: `Rowan ${i}`, title: `Rowan ${i}`, href: `/team/rowan-${i}`, imageUrl: `https://media.vivreal.io/t${i}.jpg`, source: "collection",
  raw: { name: `Rowan ${i}`, role: "Head baker", bio: "<p>Bakes at dawn.</p>", address: "1 Mill Lane", phone: "555 0100", hours: "6 to 2", ...HEAVY },
}));

/** Resale pieces with images, a hover image, a maker, a badge, a state and a button; two with no top-level photo. */
const resaleItems: Entry[] = [0, 1, 2, 3].map((i) => ({
  id: `r${i}`,
  title: `Brass lamp ${i}`,
  href: `/shop/r${i}`,
  price: "$120.00",
  ...(i === 1 ? { imageUrl: `https://media.vivreal.io/r${i}.jpg` } : {}),
  stock: i === 1 ? 0 : 1,
  source: "collection",
  raw: {
    name: `Brass lamp ${i}`, price: "$120.00", comparePrice: "$200.00", referencePrice: "$180.00",
    ...(i === 2 ? { images: [`https://media.vivreal.io/r${i}-a.jpg`, `https://media.vivreal.io/r${i}-b.jpg`] } : {}),
    ...(i === 3 ? { productImage: `https://media.vivreal.io/r${i}-p.jpg` } : {}),
    ...(i === 0 ? { image: `https://media.vivreal.io/r${i}-i.jpg` } : {}),
    imageHover: `https://media.vivreal.io/r${i}-hover.jpg`,
    brand: "Bauhaus", maker: "Studio Kalff", vendor: "Marlowe & Kept", badge: "New in", status: i === 1 ? "Sold" : "Available", statusFlag: i === 1 ? "sold" : "",
    availability: i === 1 ? "sold" : "in stock", available: i !== 1, ...(i === 0 ? { eyebrow: "1960s" } : {}), actionLabel: "Ask about this", buttonLabel: "Enquire",
    link: `https://wa.me/15550100?text=lamp-${i}`, url: `https://shop.example/lamp-${i}`, stock: i === 1 ? 0 : 1,
    ...HEAVY,
  },
}));

const trim = (items: Entry[]) => items.map((e) => detailItems.trimRelatedEntry(e));
function render(items: Entry[], displayAs?: string): string {
  return renderToStaticMarkup(React.createElement(DetailRelated as never, { items, slug: "shop", label: "More like this", ...(displayAs ? { displayAs } : {}) } as never));
}

const CASES: Array<[string, Entry[], string | undefined]> = [
  ["cards, menu items", menuItems, undefined],
  ["cards, team", teamItems, undefined],
  ["offer tiles, resale", resaleItems, "offer-tiles"],
  ["cards, resale", resaleItems, undefined],
];

test("B3 ALLOW: the trimmed entries draw byte-identical markup in both layouts, and drop the heavy fields", () => {
  assert.equal(typeof detailItems.trimRelatedEntry, "function", "trimRelatedEntry is exported");
  for (const [name, items, displayAs] of CASES) {
    const whole = render(items, displayAs);
    assert.ok(whole.length > 500, `control: ${name} draws a real row`);
    assert.equal(render(trim(items), displayAs), whole, `${name}: the trimmed row differs from the whole row`);
  }
  for (const entry of trim([...menuItems, ...resaleItems])) {
    for (const heavy of ["gallery", "body", "default_price"]) assert.equal(heavy in (entry.raw as object), false, heavy);
  }
});

/** Every field the trim keeps that the fixtures carry and some layout draws: removing it alone must change the markup. */
const DRAWN: Array<[string, Entry[], string | undefined, (e: Entry) => Entry]> = [
  ["tags", menuItems, undefined, (e) => ({ ...e, tags: undefined })],
  ["artDirectedSources", menuItems, undefined, (e) => ({ ...e, artDirectedSources: undefined })],
  ["imageSizes", menuItems, undefined, (e) => ({ ...e, imageSizes: undefined })],
  ["raw.excerpt", menuItems, undefined, (e) => ({ ...e, raw: { ...e.raw, excerpt: undefined } })],
  ["raw.imageFocus", menuItems, undefined, (e) => ({ ...e, raw: { ...e.raw, imageFocus: undefined } })],
  ["raw.imageHover", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, imageHover: undefined } })],
  ["raw.maker", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, maker: undefined, brand: undefined, vendor: undefined } })],
  ["raw.eyebrow", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, eyebrow: undefined } })],
  ["raw.status", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, status: undefined, statusFlag: undefined, badge: undefined } })],
  ["raw.image", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, image: undefined } })],
  ["raw.salePercent", menuItems, undefined, (e) => ({ ...e, raw: { ...e.raw, salePercent: undefined } })],
  ["raw.images", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, images: undefined } })],
  ["raw.productImage", resaleItems, "offer-tiles", (e) => ({ ...e, raw: { ...e.raw, productImage: undefined } })],
];

test("B3 REFUSE (the control): a planted removal of one field the layouts read changes the markup", () => {
  assert.equal(typeof detailItems.trimRelatedEntry, "function", "trimRelatedEntry is exported");
  const blind: string[] = [];
  for (const [field, items, displayAs, drop] of DRAWN) {
    if (render(items.map(drop), displayAs) === render(items, displayAs)) blind.push(field);
  }
  assert.deepEqual(blind, [], "the comparison cannot see these fields, so a trim dropping them would pass");
});

test("B3: the kept lists name every field the comparison draws", () => {
  assert.ok(Array.isArray(detailItems.RELATED_TOP_FIELDS) && Array.isArray(detailItems.RELATED_RAW_FIELDS), "the lists are exported");
  for (const [field] of DRAWN) {
    const [where, key] = field.startsWith("raw.") ? ["raw", field.slice(4)] : ["top", field];
    const list = where === "raw" ? detailItems.RELATED_RAW_FIELDS : detailItems.RELATED_TOP_FIELDS;
    assert.ok((list as readonly string[]).includes(key), `${field} is kept`);
  }
});
