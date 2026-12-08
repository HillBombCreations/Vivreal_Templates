/**
 * scripts/build-source-maps.mjs, the REAL removal function (F255 item 3: it was only ever replaced
 * by a fake that throws, and no test named a symbolic link).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeSourceMaps } from './build-source-maps.mjs';

function withRoot(fn) {
  return () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-maps-'));
    try {
      fn(root);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

test('ALLOW: removes every regular .map outside .next/cache and counts them', withRoot((root) => {
  fs.mkdirSync(path.join(root, '.next', 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, '.next', 'cache'), { recursive: true });
  fs.writeFileSync(path.join(root, '.next', 'server', 'a.js.map'), 'abcd');
  fs.writeFileSync(path.join(root, '.next', 'cache', 'b.js.map'), 'abcd');
  assert.deepEqual(removeSourceMaps(root), { files: 1, bytes: 4 });
  assert.ok(fs.existsSync(path.join(root, '.next', 'cache', 'b.js.map')));
}));

test('REFUSE: a symbolic link named .map is neither followed nor removed, and its target stays', withRoot((root) => {
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'real.js.map'), 'keep');
  fs.mkdirSync(path.join(root, '.next', 'server'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'real.js.map'), path.join(root, '.next', 'server', 'link.js.map'));
  fs.symlinkSync(outside, path.join(root, '.next', 'server', 'linkdir'), 'dir');
  assert.deepEqual(removeSourceMaps(root), { files: 0, bytes: 0 });
  assert.ok(fs.lstatSync(path.join(root, '.next', 'server', 'link.js.map')).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(outside, 'real.js.map'), 'utf8'), 'keep');
}));

test('ALLOW: a missing .next removes nothing', withRoot((root) => {
  assert.deepEqual(removeSourceMaps(root), { files: 0, bytes: 0 });
}));

test('REFUSE: any failure but a missing directory is thrown, with its code and path', withRoot((root) => {
  // `.next` as a FILE: reading it as a directory fails ENOTDIR, never swallowed.
  fs.writeFileSync(path.join(root, '.next'), 'not a directory');
  assert.throws(() => removeSourceMaps(root), (err) => err.code === 'ENOTDIR' && err.path === path.join(root, '.next'));
}));
