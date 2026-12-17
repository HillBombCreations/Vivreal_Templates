/**
 * F649 (release D; scope-part-C.md F649, progress.md 2026-11-26T14:43Z: "prove
 * the preload with a no-script read first").
 *
 * The no-script read, with the INSTALLED engine: React's server shell for a
 * TikTok mark holds its `<path>` only when the mark was preloaded in the same
 * module graph that renders it; otherwise the shell holds the empty mark box and
 * the mark comes in a later segment a reader with no scripts never shows. That
 * is why the preload lives in `SocialMarksReady`, a client component rendered in
 * the chrome's own graph, and not in the root layout's server code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../package.json", import.meta.url));
const React = require("react") as typeof import("react");
// Cast: react-dom's edge server entry, typed loosely here (only the stream is read).
const { renderToReadableStream } = require("react-dom/server.edge") as { renderToReadableStream: (el: unknown) => Promise<ReadableStream<Uint8Array>> };
const DIST = new URL("../../node_modules/@hillbombcreations/site-renderer/dist/", import.meta.url);

/** One module graph (this process), as the chrome's SSR graph is one: the glyph and the loader share one cache. */
async function shellFor(preload: boolean, platform: string): Promise<string> {
  const load = await import(new URL('lib/socialMarks/load.js', DIST).href);
  const glyphModule = await import(new URL('chrome/SocialBrandGlyph.js', DIST).href);
  if (preload) await load.preloadSocialMarks([platform]);
  const Glyph = glyphModule.socialBrandGlyph(platform);
  const stream = await renderToReadableStream(React.createElement("footer", null, React.createElement(Glyph, { className: "h-5 w-5" })));
  const first = await stream.getReader().read();
  return new TextDecoder().decode(first.value);
}

test("F649 no-script read (engine): a mark preloaded in the rendering graph is in the shell; without it, an empty box", async () => {
  // The plain read FIRST: the cache is the process's, so a preload before it would fill it.
  const plain = await shellFor(false, "tiktok");
  const preloaded = await shellFor(true, "tiktok");
  assert.match(plain, /data-social-mark/, "control: the box is drawn when nothing is preloaded");
  assert.doesNotMatch(plain, /<path/, "no mark in the shell without a preload");
  assert.match(preloaded, /<path/, "the preloaded mark is drawn in the shell");
});

const PLATFORMS = new URL("./socialMarkPlatforms.ts", import.meta.url);

test("F649 ALLOW: the site's listed platforms, once each, from its links and the footer's own list", async () => {
  assert.ok(existsSync(PLATFORMS), "src/lib/socialMarkPlatforms.ts exists");
  const { siteSocialPlatforms } = (await import(PLATFORMS.href)) as typeof import("./socialMarkPlatforms.ts");
  assert.deepEqual(
    siteSocialPlatforms({
      socialLinks: [{ type: "TikTok " }, { type: "instagram" }, { type: "" }, null],
      footer: { socialLinks: [{ platform: "pinterest" }, { platform: "instagram" }] },
    }),
    ["TikTok", "instagram", "pinterest"],
  );
});

test("F649 REFUSE: a site with no social links preloads nothing; the layout wraps the chrome and the wrapper suspends only on the server", async () => {
  assert.ok(existsSync(PLATFORMS), "src/lib/socialMarkPlatforms.ts exists");
  const { siteSocialPlatforms } = (await import(PLATFORMS.href)) as typeof import("./socialMarkPlatforms.ts");
  assert.deepEqual(siteSocialPlatforms({}), []);
  assert.deepEqual(siteSocialPlatforms(null), []);
  const layout = readFileSync(new URL("../app/sr/[site]/[v]/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<SocialMarksReady platforms=\{siteSocialPlatforms\(siteData\)\}>/);
  const wrapper = readFileSync(new URL("../components/SocialMarksReady/index.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.match(wrapper, /^'use client';/, "rendered in the chrome's graph");
  assert.match(wrapper, /if \(typeof window === 'undefined'\) use\(ready\);/, "suspends on the server only");
  assert.doesNotMatch(wrapper, /<Suspense/, "no box of its own (F323)");
});
