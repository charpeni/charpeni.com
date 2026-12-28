import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';

/**
 * A post's social card is its `ogImage`, its banner (`image`), or the card
 * `node scripts/generateOgImages.ts` writes, in that order (getOgImagePath in
 * src/utils/postMeta.ts). That script is run by hand, and a post without any
 * of them silently shares the site's default card.
 */
const ROOT = new URL('../', import.meta.url);

test('every post has a social card of its own', () => {
  const missing = [];
  for (const post of readdirSync(new URL('posts', ROOT))) {
    if (!post.endsWith('.mdx')) continue;
    const slug = post.replace(/\.mdx$/, '');
    const [, frontmatter] = readFileSync(
      new URL(`posts/${post}`, ROOT),
      'utf8',
    ).split(/^---$/m);
    const field = (name) =>
      frontmatter
        .match(new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm'))?.[1]
        .replace(/^(['"])(.*)\1$/, '$2');
    const card =
      field('ogImage') ?? field('image') ?? `/static/images/${slug}/og.png`;
    const file = statSync(new URL(`public${card}`, ROOT), {
      throwIfNoEntry: false,
    });
    if (!file?.isFile()) missing.push(`${slug}: ${card}`);
  }
  assert.deepEqual(
    missing,
    [],
    'run `node scripts/generateOgImages.ts` and commit the new og.png, or fix the path in `ogImage` or `image`',
  );
});
