/**
 * UPLOADED-VIDEO-FIELD: a video uploaded into a list field named `video` did not play in a site's Video section. The
 * mapper skips that field when it looks for a row's picture (C12), and the section looks for a file under `imageUrl`
 * once it has found no address, so it found neither. The video's captions are read off the same row by the address
 * that plays, so they could not show there either.
 *
 * Each row goes through this app's own mapper and the engine's real Video section (by path: the package entry imports
 * `next/link`, which plain Node cannot load).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import VideoLayout from '../../../../node_modules/@hillbombcreations/site-renderer/dist/layouts/VideoLayout.js';
import StatsLayout from '../../../../node_modules/@hillbombcreations/site-renderer/dist/layouts/StatsLayout.js';
import { withoutSeedFields } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/lib/seedCopy.js';
import { videoWordsFor } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/lib/videoWords.js';
import { parseEmbed } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/lib/embed.js';
import { toContentItem } from './mapItem.ts';

const FILE = 'https://media.vivreal.io/acme/oven.mp4?Expires=1&Signature=a';
const PICTURE = 'https://media.vivreal.io/acme/oven.jpg?Expires=1&Signature=b';
const media = (source: string, words: object = {}) => ({ key: 'acme/x', currentFile: { source }, ...words });
const SPOKEN = { captions: [{ lang: 'en', cues: [{ start: 0, end: 2, text: 'The oven is on at four.' }] }] };

const row = (fields: Record<string, unknown>) => toContentItem({ _id: 'r1', objectValue: { title: 'The oven', ...fields } }, 'collection');
const drawn = (fields: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(VideoLayout as never, { items: [row(fields)] } as never));
const playing = (html: string) => /<video src="([^"]*)"/.exec(html)?.[1]?.replaceAll('&amp;', '&');

test('ALLOW: a video uploaded into the field `video` plays in the Video section', () => {
  assert.equal(playing(drawn({ video: media(FILE) })), FILE);
  assert.equal(playing(drawn({ url: '  ', video: media(FILE) })), FILE, 'an empty address is no address');
});

test('ALLOW: its captions and what it shows reach the section with it', () => {
  const html = drawn({ video: media(FILE, { ...SPOKEN, shows: 'A baker opens the oven.' }) });
  assert.match(html, /data-video-words=""/);
  assert.match(html, /The oven is on at four\./);
  assert.match(html, /A baker opens the oven\./);
  assert.doesNotMatch(drawn({ video: media(FILE) }), /data-video-words/, 'control: a video with no words has no line');
});

test('ALLOW: a row that also links somewhere plays its video, not the page it links to', () => {
  assert.equal(playing(drawn({ video: media(FILE), link: '/breads' })), FILE);
});

test('REFUSE: a very long address in the field `video` is not handed on, and costs no time', () => {
  const objectValue = { title: 'The oven', video: media(`https://a.test/${'.mp4?'.repeat(40_000)}#\nx`) };
  const start = performance.now();
  assert.equal(toContentItem({ _id: 'r1', objectValue }, 'collection').raw, objectValue, "the row's own fields, untouched");
  const took = performance.now() - start;
  assert.ok(took < 1_000, `took ${Math.round(took)} ms, the limit is 1000`);
});

test('REFUSE: a list is no address: one very long text in it costs no time, and one short address in it is not handed on', () => {
  for (const [name, address] of [['long', `https://a.test/${'.mp4?'.repeat(40_000)}#\nx`], ['short', FILE]]) {
    const objectValue = { title: 'The oven', video: { key: 'acme/x', currentFile: { source: [address] } } };
    const start = performance.now();
    const { raw } = toContentItem({ _id: 'r1', objectValue }, 'collection');
    const took = performance.now() - start;
    assert.ok(took < 1_000, `${name}: took ${Math.round(took)} ms, the limit is 1000`);
    assert.equal(raw, objectValue, `${name}: the row's own fields, untouched`);
  }
});

test('ALLOW: the longest address a stored file can have is still handed on', () => {
  // A key is at most 512 bytes, three characters each when all are encoded, and a signature is 344.
  const longest = `https://media.vivreal.io/vivreal-${'b'.repeat(55)}/${'%E8'.repeat(508)}.mp4?Expires=1790000000&Signature=${'s'.repeat(344)}&Key-Pair-Id=${'K'.repeat(14)}`;
  assert.ok(longest.length > 2_000, 'control: it stands near the limit');
  assert.equal(row({ video: media(longest) }).raw?.videoUrl, longest);
});

test('REFUSE: a row with a picture is handed on exactly as before, with or without a video beside it', () => {
  for (const fields of [{ image: media(PICTURE) }, { image: media(PICTURE), video: media(FILE, SPOKEN) }, { coverArt: media(PICTURE), video: media(FILE) }]) {
    const objectValue = { title: 'The oven', ...fields };
    const item = toContentItem({ _id: 'r1', objectValue }, 'collection');
    assert.equal(item.imageUrl, PICTURE);
    assert.equal(item.raw, objectValue, "the row's own fields, untouched");
  }
});

test("REFUSE: an address the owner typed still wins over the upload, and the row's fields are untouched", () => {
  const typed = 'https://youtu.be/dQw4w9WgXcQ';
  for (const field of ['url', 'videoUrl', 'src', 'embedUrl']) {
    const objectValue = { title: 'The oven', [field]: typed, video: media(FILE) };
    assert.equal(toContentItem({ _id: 'r1', objectValue }, 'collection').raw, objectValue, field);
    assert.match(drawn({ [field]: typed, video: media(FILE) }), /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/, field);
  }
  // The carousel reads `videoUrl` before a YouTube address, so one keeps the row as it is too.
  const channel = { title: 'The oven', youtubeUrl: typed, video: media(FILE) };
  assert.equal(toContentItem({ _id: 'r1', objectValue: channel }, 'collection').raw, channel);
});

test("REFUSE: the video is still never a row's picture, and a row with no video gains nothing", () => {
  assert.equal(row({ video: media(FILE) }).imageUrl, undefined, 'C12: a card would draw the file as a broken picture');
  const plain = { title: 'The oven', videoCaptions: media('https://media.vivreal.io/acme/oven.vtt') };
  assert.equal(toContentItem({ _id: 'r1', objectValue: plain }, 'collection').raw, plain);
  assert.equal(drawn({ video: { key: 'acme/x' } }), '', 'control: an upload with no signed address draws nothing, as before');
});

test('REFUSE: a file no player takes is not handed on (the section would put it in a frame); every file one takes is', () => {
  const seen = { plays: 0, stays: 0 };
  for (const end of ['mp4', 'MOV', 'm4v', 'webm', '3gp', '3g2', 'jpg', 'png', 'svg', 'pdf', 'avi', 'mkv', 'ogv', 'mp3', 'mp4.zip']) {
    const file = `https://media.vivreal.io/acme/oven.${end}?Expires=1&Signature=a`;
    const plays = parseEmbed(file).kind === 'mp4';
    seen[plays ? 'plays' : 'stays'] += 1;
    assert.equal(row({ video: media(file) }).raw?.videoUrl, plays ? file : undefined, end);
    if (plays) assert.equal(playing(drawn({ video: media(file) })), file, end);
    else assert.equal(drawn({ video: media(file) }), '', end);
  }
  assert.deepEqual(seen, { plays: 6, stays: 9 }, 'control: both kinds were asked');
});

test('ALLOW: what reads every field of a row draws the same with the address there as without it', () => {
  const stats = (item: object) => renderToStaticMarkup(createElement(StatsLayout as never, { items: [item] } as never));
  for (const fields of [{ video: media(FILE, SPOKEN) }, { video: media(FILE), guests: 1200 }, { guests: '1,200', video: media(FILE) }, { image: media(PICTURE), video: media(FILE) }, { guests: 7 }]) {
    const item = row(fields);
    assert.ok(item.raw);
    const stored = { title: 'The oven', ...fields };
    assert.equal(stats(item), stats({ ...item, raw: stored }), 'the numbers section');
    assert.deepEqual(videoWordsFor(item.raw, FILE), videoWordsFor(stored, FILE), "the video's words");
    assert.equal(withoutSeedFields(item.raw), item.raw, 'nothing in it is a starter text');
  }
  assert.match(stats(row({ video: media(FILE), guests: 1200 })), />1,200</, 'control: the section reads the row');
  assert.match(stats(row({ video: media(FILE) })), />--</, 'control: an address is no number');
});
