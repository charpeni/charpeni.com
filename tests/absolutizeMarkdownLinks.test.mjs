import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { parseFrontmatter } from '@astrojs/markdown-remark';
import remarkMdx from 'remark-mdx';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

import { absolutizeMarkdownLinks } from '../src/utils/absolutizeMarkdownLinks.ts';

const SITE = 'https://example.com';
const absolutize = (source) => absolutizeMarkdownLinks(source, SITE);
const crlf = (text) => text.replaceAll('\n', '\r\n');

test('links and images become absolute, other URLs stay', () => {
  assert.equal(
    absolutize('[a](/blog/a) ![b](/b.png "B") [c](//cdn/c) [d](#d) [e](./e)'),
    `[a](${SITE}/blog/a) ![b](${SITE}/b.png "B") [c](//cdn/c) [d](#d) [e](./e)`,
  );
});

test('links in code stay as they are, and links after it are found', () => {
  const link = '[a](/a)';
  const image = '<Image src="/a.png" />';
  for (const code of [
    `\`${link}\``,
    `\`\`\`mdx\n${link}\n${image}\n\`\`\``,
    // Quoted, as in a callout.
    `> \`\`\`md\n> ${link}\n> \`\`\``,
    // In a list, on its own line or on the one of the marker.
    `- item\n\n  \`\`\`md\n  ${link}\n  \`\`\``,
    `- \`\`\`md\n  ${link}\n  \`\`\``,
    // A fence in the code: a longer one around it, or a quoted one in it.
    `\`\`\`\`md\n\`\`\`\n${link}\n\`\`\`\n\`\`\`\``,
    `\`\`\`md\n> \`\`\`\n${link}\n\`\`\``,
  ]) {
    const source = `${link}\n\n${code}\n\n${link}\n\n${image}\n`;
    const expected = `[a](${SITE}/a)\n\n${code}\n\n[a](${SITE}/a)\n\n<Image src="${SITE}/a.png" />\n`;
    assert.equal(absolutize(source), expected);
    assert.equal(absolutize(crlf(source)), crlf(expected));
  }
});

test('an image from another host stays in the frontmatter', () => {
  const source = "---\nimage: '//cdn/a.png'\n---\n";
  assert.equal(absolutize(source), source);
});

test('JSX attributes with a static URL become absolute', () => {
  assert.equal(
    absolutize('<a href=\'/a\' data-src="/b"><img src={`/c`} /></a>'),
    `<a href='${SITE}/a' data-src="/b"><img src={\`${SITE}/c\`} /></a>`,
  );
});

test('the images in the frontmatter become absolute', () => {
  const source = `---
image: '/a.png'
ogImage: "/b.png"
summary: 'Not a <Link> component'
---

[a](/a)
`;
  const expected = `---
image: '${SITE}/a.png'
ogImage: "${SITE}/b.png"
summary: 'Not a <Link> component'
---

[a](${SITE}/a)
`;
  // Everything that Astro reads as frontmatter.
  for (const format of [
    (text) => text,
    crlf,
    (text) => text.replace("'\n---\n", "'\n--- \n"),
    (text) => `\n${text}`,
    (text) => `\uFEFF${text}`,
  ]) {
    assert.equal(absolutize(format(source)), format(expected));
  }
});

/** Links and code of a post, as the build sees them. */
function parse(source) {
  const { rawFrontmatter, content } = parseFrontmatter(source);
  assert.ok(rawFrontmatter);
  const links = [];
  const code = [];
  visit(unified().use(remarkParse).use(remarkMdx).parse(content), (node) => {
    if (node.type === 'link' || node.type === 'image') links.push(node.url);
    if (node.type === 'code' || node.type === 'inlineCode') {
      code.push(node.value);
    }
  });
  return { links, code };
}

test('no post exports a relative link or changes its code', () => {
  const posts = new URL('../posts/', import.meta.url);
  for (const file of readdirSync(posts).filter((f) => f.endsWith('.mdx'))) {
    const source = readFileSync(new URL(file, posts), 'utf8');
    const before = parse(source);
    const after = parse(absolutize(source));
    assert.deepEqual(
      after.links,
      before.links.map((url) => url.replace(/^\/(?!\/)/, `${SITE}/`)),
      `${file}: links`,
    );
    assert.deepEqual(after.code, before.code, `${file}: code`);
  }
});
