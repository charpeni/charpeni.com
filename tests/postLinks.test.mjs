import assert from 'node:assert/strict';
import test from 'node:test';

import { idFromHash, parsePostLink } from '../src/utils/postLinks.ts';

test('a post link splits into its slug and heading', () => {
  assert.deepEqual(parsePostLink('/blog/stop-using-yarn-classic'), {
    slug: 'stop-using-yarn-classic',
    hash: '',
  });
  assert.deepEqual(parsePostLink('/blog/stop-using-yarn-classic#yarn-berry'), {
    slug: 'stop-using-yarn-classic',
    hash: '#yarn-berry',
  });
  // Dots and slashes end a slug, but they are fine inside a heading id.
  assert.deepEqual(parsePostLink('/blog/post#v1.4/notes'), {
    slug: 'post',
    hash: '#v1.4/notes',
  });
});

test('links without a window of their own are left to the browser', () => {
  for (const href of [
    '/blog',
    '/blog/',
    '/blog/rss.xml',
    '/blog/post.md',
    '/blog/post.md#heading',
    '/blog/post/content',
    '/blog/post?utm_source=x#heading',
    '/contact',
    '#heading',
    'https://example.com/blog/post#heading',
  ]) {
    assert.equal(parsePostLink(href), null, href);
  }
});

test('idFromHash decodes the id, and survives a malformed escape', () => {
  assert.equal(idFromHash('#yarn-berry'), 'yarn-berry');
  assert.equal(idFromHash('#caf%C3%A9'), 'café');
  assert.equal(idFromHash('#100%'), '100%');
  assert.equal(idFromHash('#'), '');
  assert.equal(idFromHash(''), '');
});
