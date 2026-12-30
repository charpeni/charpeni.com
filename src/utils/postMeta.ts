import readingTime from 'reading-time';

import imageMeta from '@/generated/imageMeta.json';

import type { CollectionEntry } from 'astro:content';

// Generated OG cards on disk (scripts/generateOgImages). Lazy glob: only the
// key set is consulted, no file is ever loaded — an existence check that,
// unlike fs.existsSync, also works in the Cloudflare prerender sandbox.
const OG_CARDS = import.meta.glob('/public/static/images/*/og.png');

type ImageMeta = {
  size: number;
  mimeType: string;
  width: number;
  height: number;
  blurDataURL?: string;
  variants?: { w: number; path: string }[];
};

/** By path, such as `/static/images/…`. */
const images: Record<string, ImageMeta | undefined> = imageMeta;

export const SITE_URL = 'https://charpeni.com';

export type Post = CollectionEntry<'posts'>;

// Each tag page and post page asks for the stats of every post.
const statsByBody = new Map<
  string,
  { wordCount: number; readingTime: ReturnType<typeof readingTime> }
>();

/**
 * Computed post metadata — the fields the old utils/mdx.ts injected into
 * frontmatter at build time, now derived on demand. Uses the same
 * `reading-time` package so displayed "X min read" strings stay identical.
 */
export function getReadingStats(body: string) {
  const hit = statsByBody.get(body);
  if (hit) return hit;
  const stats = {
    wordCount: body.split(/\s+/g).length,
    readingTime: readingTime(body),
  };
  if (import.meta.env.PROD) statsByBody.set(body, stats);
  return stats;
}

/** A post as the terminal lists it. Each terminal page has all of them as JSON,
 * so leave out what the terminal doesn't use. */
export type TermPost = Pick<Post['data'], 'title' | 'publishedAt' | 'tags'> & {
  slug: Post['id'];
  readingTimeText: string;
};

export function toTermPost({ id, data, body }: Post): TermPost {
  const { title, publishedAt, tags } = data;
  const readingTimeText = getReadingStats(body ?? '').readingTime.text;
  return { slug: id, title, publishedAt, tags, readingTimeText };
}

export function sortByPublishedAt(posts: Post[]) {
  return posts.toSorted(
    (a, b) =>
      Number(new Date(b.data.publishedAt)) -
      Number(new Date(a.data.publishedAt)),
  );
}

/** "Dec 16", or "Dec 16, 2026" with the year. */
export function formatDay(iso: string, year?: 'numeric') {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year,
    timeZone: 'UTC',
  });
}

/** The parts of the series of a post in reading order. None if it is alone. */
export function getSeriesParts(post: Post, posts: Post[]): Post[] {
  const { series } = post.data;
  const parts = series
    ? sortByPublishedAt(posts.filter((p) => p.data.series === series))
    : [];
  return parts.length > 1 ? parts.toReversed() : [];
}

/**
 * Social-preview image resolution: explicit `ogImage` → custom banner
 * (`image`) → generated per-post OG card
 * (public/static/images/<slug>/og.png, produced by scripts/generateOgImages)
 * → sitewide default (handled by the layout).
 */
export function getOgImagePath(post: Post): string | undefined {
  if (post.data.ogImage) return post.data.ogImage;
  if (post.data.image) return post.data.image;
  const ogImageRelative = `/static/images/${post.id}/og.png`;
  if (`/public${ogImageRelative}` in OG_CARDS) {
    return ogImageRelative;
  }
  return undefined;
}

/**
 * Base64 blur placeholder for the banner (parity with the old
 * `blurDataURL`); rendered as a background under the banner <img> so the
 * blur-up behavior survives without next/image. Precomputed at config load
 * (astro.config.mjs buildImageMeta) — plaiceholder needs sharp, which can't
 * run in the Cloudflare prerender sandbox.
 */
export function getBlurDataURL(image: string | undefined): string | undefined {
  if (!image) return undefined;
  return images[image]?.blurDataURL;
}

/**
 * Byte size + MIME type for RSS enclosures, and dimensions for og:image (same
 * generated map). Undefined for images no post references.
 */
export function getImageMeta(
  image: string,
): Omit<ImageMeta, 'blurDataURL' | 'variants'> | undefined {
  return images[image];
}

/**
 * WebP srcset for a /static/images asset (variants generated at config
 * load under /_opt — the original URL stays canonical). Undefined for
 * unoptimized images (gif/svg, anything animated) and unknown ones, in which
 * case callers render the plain original.
 */
export function getResponsiveImage(
  image: string,
): (Pick<ImageMeta, 'width' | 'height'> & { srcset: string }) | undefined {
  const entry = images[image];
  if (!entry?.variants?.length) return undefined;
  return {
    srcset: entry.variants.map((v) => `${v.path} ${v.w}w`).join(', '),
    width: entry.width,
    height: entry.height,
  };
}
