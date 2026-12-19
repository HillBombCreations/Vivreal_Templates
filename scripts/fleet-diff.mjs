#!/usr/bin/env node
/**
 * The classified full-fleet diff (release E OQ-E2, plan D-E-3; hosting design 6.5), run by the release engineer before
 * every flip, never by a workflow (P-no-long-ci): every listed host's pages are fetched twice, as the public answers
 * them today (the live answer) and from the idle slot's function URL with the edge secret and the host path, at a
 * bounded rate. Each pair is reduced to a normalised content signature first (status, Location, canonical, title,
 * main text, links, site marker; signed query strings and trace ids removed), and each field that differs is matched
 * against the expected-change manifest (by host and path, and by kind of change). A difference the manifest does not
 * name is NOT PLANNED and stops the flip (exit 1). The sorted list (not planned first) is written to --out and its
 * sha256 printed: an owner reads that list, and the flip takes the sha256.
 *
 * TPL-234-NOTES N5: the list records the idle slot's CodeSha256 the diff was read against (`--idle-code-sha256`, the
 * stack's BlueCodeSha256 or GreenCodeSha256 for the idle slot), and the flip takes it too and refuses unless the idle
 * slot still holds that code, so a diff read against one build can never flip another.
 *
 * Usage (the edge secret's VALUE in VIVREAL_EDGE_SECRET, from the engineer's own shell, never printed):
 *   node scripts/fleet-diff.mjs --hosts <hosts.json> --expected <expected.json> --idle <function URL> --out <list.json>
 *     --idle-code-sha256 <the idle slot's CodeSha256> [--rate 10]
 * hosts.json: [{ "host": "example.test", "paths": ["/", "/menu"] }, ...] (paths default to ["/"]).
 * expected.json: [{ "host": "*" | "<host>", "path": "*" | "<path prefix>", "kind": "<kind>", "why": "<row id>" }, ...].
 * Exit 0: every difference planned. Exit 1: a NOT PLANNED difference or a fetch failure. Exit 2: refused input.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const KINDS = Object.freeze(['status', 'location', 'canonical', 'title', 'text', 'links', 'marker']);
export const EDGE_HEADER = 'x-vivreal-edge';
/** A Lambda CodeSha256: base64 of a sha256, as the stack's slot parameters and the flip's input hold it. */
export const CODE_SHA256 = /^[A-Za-z0-9+/]{43}=$/;

/** Query keys that change on every answer without the page changing: signed media and trace ids. */
const VOLATILE_QUERY = /^(x-amz-[a-z-]+|signature|expires|key-pair-id|policy|sentry-trace|traceparent|_rsc)$/i;
const VOLATILE_TEXT = [/\b[0-9a-f]{32}\b/gi, /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi];

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** A URL with its volatile query keys removed, relative URLs kept as written. */
export function stableUrl(raw) {
  if (!raw) return '';
  const value = decode(raw.trim());
  let url;
  try {
    url = new URL(value, 'http://relative.invalid');
  } catch {
    return value;
  }
  for (const key of [...url.searchParams.keys()]) if (VOLATILE_QUERY.test(key)) url.searchParams.delete(key);
  const out = url.origin === 'http://relative.invalid' ? `${url.pathname}${url.search}${url.hash}` : url.toString();
  return out;
}

function stableText(html) {
  const body = /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<body[\s>][\s\S]*<\/body>/i.exec(html)?.[0] ?? html;
  let text = decode(
    body
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  );
  for (const re of VOLATILE_TEXT) text = text.replace(re, '#');
  return text.replace(/\s+/g, ' ').trim();
}

/** The normalised signature of one answer. Pure. */
export function signature({ status, headers = {}, body = '' }) {
  const html = String(body);
  const attr = (re) => stableUrl(re.exec(html)?.[1] ?? '');
  const links = [...html.matchAll(/<a\s[^>]*href="([^"]*)"/gi)].map((m) => stableUrl(m[1])).filter(Boolean);
  return {
    status: String(status),
    location: stableUrl(headers.location ?? ''),
    canonical: attr(/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i),
    title: decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim(),
    text: stableText(html),
    links: [...new Set(links)].sort().join('\n'),
    marker: /<meta[^>]+name="vivreal-site-marker"[^>]+content="([^"]*)"/i.exec(html)?.[1] ?? '',
  };
}

/** The kinds that differ between two signatures, in KINDS order. Pure. */
export function differingKinds(live, idle) {
  return KINDS.filter((kind) => live[kind] !== idle[kind]);
}

const matches = (pattern, value) => pattern === '*' || pattern === value || (pattern.endsWith('*') && value.startsWith(pattern.slice(0, -1)));

/** Each difference as planned (with the manifest row's why) or not planned; not planned first, then by host, path, kind. Pure. */
export function classify(differences, expected) {
  const rows = differences.map((d) => {
    const row = expected.find((e) => matches(e.host, d.host) && matches(e.path, d.path) && e.kind === d.kind);
    return row ? { ...d, planned: true, why: row.why } : { ...d, planned: false };
  });
  return rows.sort(
    (a, b) => Number(a.planned) - Number(b.planned) || a.host.localeCompare(b.host) || a.path.localeCompare(b.path) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind),
  );
}

function validExpected(rows) {
  return Array.isArray(rows) && rows.every((r) => r && typeof r.host === 'string' && typeof r.path === 'string' && KINDS.includes(r.kind) && typeof r.why === 'string' && r.why);
}

async function fetchAnswer(url, headers) {
  const r = await fetch(url, { headers, redirect: 'manual' });
  const out = {};
  r.headers.forEach((v, k) => {
    out[k] = v;
  });
  return { status: r.status, headers: out, body: await r.text() };
}

/** Compares every page; `fetchPair` is injectable for tests. Returns { differences, failures }. */
export async function compareFleet({ hosts, fetchPair, rate = 10, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const differences = [];
  const failures = [];
  const gapMs = Math.ceil(1000 / rate) * 2;
  for (const entry of hosts) {
    for (const p of entry.paths ?? ['/']) {
      try {
        const { live, idle } = await fetchPair(entry.host, p);
        for (const kind of differingKinds(signature(live), signature(idle))) differences.push({ host: entry.host, path: p, kind });
      } catch (err) {
        failures.push({ host: entry.host, path: p, error: err instanceof Error ? err.name : 'Error' });
      }
      await sleep(gapMs);
    }
  }
  return { differences, failures };
}

/** The sorted list an owner reads: the idle code first, then the page count, the failures and the differences. Pure. */
export function listOf({ idleCodeSha256, hosts, failures, differences }) {
  return { idleCodeSha256, pages: hosts.reduce((n, h) => n + (h.paths ?? ['/']).length, 0), failures, differences };
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv) {
  const [hostsFile, expectedFile, idle, out] = ['--hosts', '--expected', '--idle', '--out'].map((n) => arg(argv, n));
  const idleCodeSha256 = arg(argv, '--idle-code-sha256') ?? '';
  const rate = Number(arg(argv, '--rate') ?? 10);
  const secret = process.env.VIVREAL_EDGE_SECRET;
  if (!hostsFile || !expectedFile || !idle || !out || !secret || !(rate > 0 && rate <= 20)) {
    console.log('REFUSED: --hosts, --expected, --idle, --out, VIVREAL_EDGE_SECRET and a --rate of 20 or less are required');
    return 2;
  }
  if (!CODE_SHA256.test(idleCodeSha256)) {
    console.log("REFUSED: --idle-code-sha256 must be the idle slot's CodeSha256 (44 base64 characters), the code this diff reads");
    return 2;
  }
  const hosts = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
  const expected = JSON.parse(fs.readFileSync(expectedFile, 'utf8'));
  if (!Array.isArray(hosts) || hosts.length === 0) {
    console.log('REFUSED: the hosts list is empty (an empty diff proves nothing)');
    return 2;
  }
  if (!validExpected(expected)) {
    console.log('REFUSED: every expected row needs host, path, a known kind and a why');
    return 2;
  }
  const base = idle.replace(/\/+$/, '');
  const fetchPair = async (host, p) => ({
    live: await fetchAnswer(`https://${host}${p}`, {}),
    idle: await fetchAnswer(`${base}/_h/${host}${p}`, { [EDGE_HEADER]: secret }),
  });
  const { differences, failures } = await compareFleet({ hosts, fetchPair, rate });
  const list = listOf({ idleCodeSha256, hosts, failures, differences: classify(differences, expected) });
  const text = `${JSON.stringify(list, null, 2)}\n`;
  fs.writeFileSync(out, text);
  const unplanned = list.differences.filter((d) => !d.planned).length;
  console.log(`pages ${list.pages}, differences ${list.differences.length} (not planned ${unplanned}), fetch failures ${failures.length}`);
  console.log(`sorted list sha256 ${createHash('sha256').update(text).digest('hex')} (${out}), read against idle code ${idleCodeSha256}`);
  if (unplanned > 0 || failures.length > 0) {
    console.log('STOP: a difference no manifest row names, or a page that could not be read; do not flip');
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
