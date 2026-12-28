/**
 * Post links as the window manager sees them. Dependency-free so it is
 * unit-testable under `node --test` (see tests/postLinks.test.mjs).
 */

export type PostLink = { slug: string; hash: string };

/**
 * The post a root-relative link points to, with its `#heading` if it has one.
 * Null for anything the manager has no window for (other paths, the `.md`
 * source, a query string): the browser follows those links itself.
 */
export function parsePostLink(href: string): PostLink | null {
  const match = /^\/blog\/([^/.?#]+)(#.*)?$/.exec(href);
  return match ? { slug: match[1], hash: match[2] ?? '' } : null;
}

/** The element id a URL hash names ('' for none), percent-decoded. */
export function idFromHash(hash: string): string {
  const id = hash.replace(/^#/, '');
  try {
    return decodeURIComponent(id);
  } catch {
    // A stray `%` isn't a valid escape: take the hash literally.
    return id;
  }
}
