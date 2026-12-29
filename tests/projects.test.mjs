import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { projects } from '../src/data/projects.ts';

test('the project icons are 16x16, in colors that they define', () => {
  for (const { id, icon } of projects) {
    assert.equal(icon.rows.length, 16, id);
    for (const row of icon.rows) {
      assert.equal(row.length, 16, `${id}: ${row}`);
      for (const char of row) {
        assert.ok(char === '.' || char in icon.colors, `${id}: ${char}`);
      }
    }
  }
});

test('every download number that a project shows is in the snapshot', () => {
  const { monthly } = JSON.parse(
    readFileSync(new URL('../src/data/npmDownloads.json', import.meta.url)),
  );
  for (const { npm } of projects) {
    if (npm?.showDownloads) {
      assert.ok(
        monthly[npm.name] > 0,
        `run fetchNpmDownloads.mjs: ${npm.name}`,
      );
    }
  }
});

test('the posts about a project exist', () => {
  for (const slug of projects.flatMap(({ posts }) => posts ?? [])) {
    const post = new URL(`../posts/${slug}.mdx`, import.meta.url);
    assert.ok(existsSync(post), slug);
  }
});
