import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cloudflare from '@astrojs/cloudflare';
import { parseFrontmatter, unified } from '@astrojs/markdown-remark';
import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

import { isAnimatedImage } from './src/lib/isAnimatedImage.ts';
import {
  rehypePlugins,
  remarkPreserveCodeMeta,
} from './src/lib/mdxPipeline.ts';

/**
 * Path → ISO lastmod map, so the sitemap emits a meaningful <lastmod> instead
 * of the build timestamp. A post has its frontmatter date (`updatedAt` wins
 * over `publishedAt`), the homepage and the tag pages have the one of their
 * newest post, and /contributions the one of its data. Search engines ignore
 * <lastmod> on a site where it changes without the page, so any other page
 * goes without. Port of the old next-sitemap.config.js.
 */
function buildLastmodMap() {
  const postsDir = fileURLToPath(new URL('./posts', import.meta.url));
  const map = new Map();
  const keepNewest = (pathname, iso) => {
    if (!(map.get(pathname) > iso)) map.set(pathname, iso);
  };
  for (const file of fs.readdirSync(postsDir)) {
    if (!file.endsWith('.mdx')) continue;
    const source = fs.readFileSync(path.join(postsDir, file), 'utf8');
    const {
      publishedAt,
      updatedAt,
      tags = [],
    } = parseFrontmatter(source).frontmatter;
    if (!publishedAt) continue;
    const iso = new Date(updatedAt ?? publishedAt).toISOString();
    map.set(`/blog/${file.replace(/\.mdx$/, '')}`, iso);
    keepNewest('/', iso);
    for (const tag of tags) keepNewest(`/tags/${tag}`, iso);
  }
  const { generatedAt } = JSON.parse(
    fs.readFileSync(
      new URL('./src/data/githubProfile.json', import.meta.url),
      'utf8',
    ),
  );
  map.set('/contributions', new Date(generatedAt).toISOString());
  return map;
}

const lastmodByPath = buildLastmodMap();

/**
 * Precomputed image metadata + responsive variants. Runs here — in Node, at
 * config load — because the Cloudflare adapter prerenders pages inside
 * workerd, where node:fs and sharp do not exist. Per referenced image:
 * - byte size + MIME (RSS enclosures) and dimensions (og:image)
 * - plaiceholder blur placeholder (banner blur-up)
 * - WebP variants at responsive widths, written to public/_opt (gitignored)
 *   so published /static/images URLs (og:image, RSS, old links) never move —
 *   pages add them as <img srcset>, replacing what next/image used to do.
 * Cache by bytes and banner role so a fresh checkout can reuse CI variants.
 */
async function buildImageMeta() {
  const sharp = (await import('sharp')).default;
  const { getPlaiceholder } = await import('plaiceholder');
  const postsDir = fileURLToPath(new URL('./posts', import.meta.url));
  const publicDir = fileURLToPath(new URL('./public', import.meta.url));
  const outFile = fileURLToPath(
    new URL('./src/generated/imageMeta.json', import.meta.url),
  );
  const MIME = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
  };
  const VARIANT_WIDTHS = [384, 640, 828, 1080, 1200, 1600];
  // GIFs, SVGs, and animated images of any type are served as-is. By default,
  // sharp keeps only the first frame when it resizes, and the browser would
  // pick that still variant over the original.
  const VARIANT_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

  // Collect every referenced image: frontmatter banners (also get blur
  // placeholders), in-body /static/images refs, and the hero avatar.
  const banners = new Set();
  const referenced = new Set(['/static/images/nicolas_charpentier.jpeg']);
  for (const file of fs.readdirSync(postsDir)) {
    if (!file.endsWith('.mdx')) continue;
    const source = fs.readFileSync(path.join(postsDir, file), 'utf8');
    const banner = source.match(/^image:\s*['"]?([^'"\n]+?)['"]?$/m)?.[1];
    if (banner) {
      banners.add(banner);
      referenced.add(banner);
    }
    for (const match of source.matchAll(
      /\/static\/images\/[^\s'"`)}>]+\.(?:png|jpe?g|gif|webp)/g,
    )) {
      referenced.add(match[0]);
    }
  }

  let previous = {};
  try {
    previous = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  } catch {
    // First run or corrupt cache — rebuild everything.
  }

  // Check needs the full JSON shape, but does not consume encoded WebPs.
  const metadataOnly = process.argv[2] === 'check';
  // Two extensions with the same stem can target the same WebP. Preserve
  // the original processing order if such a pair is ever introduced.
  const inputs = [...referenced];
  const stems = new Set(inputs.map((image) => image.replace(/\.[^.]+$/, '')));
  const concurrency = stems.size === inputs.length ? 4 : 1;
  const results = [];
  const pending = inputs.entries();
  // Keep the number of live image buffers and concurrent libvips calls bounded.
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (const [index, image] of pending) {
        const entry = await processImage(image);
        if (entry) results[index] = [image, entry];
      }
    }),
  );
  const meta = Object.fromEntries(results.filter(Boolean));

  // A restored cache may include variants from a post that no longer uses them.
  if (process.env.CI && !metadataOnly) {
    const keep = new Set(
      Object.values(meta).flatMap((entry) => entry.variants.map((v) => v.path)),
    );
    for (const file of fs.globSync('_opt/**/*.webp', { cwd: publicDir })) {
      if (!keep.has('/' + file.split(path.sep).join('/')))
        fs.unlinkSync(path.join(publicDir, file));
    }
  }

  async function processImage(image) {
    const filePath = path.join(publicDir, image);
    if (!fs.existsSync(filePath)) return;
    const buffer = fs.readFileSync(filePath);
    const stamp = createHash('sha256')
      .update(banners.has(image) ? 'banner:' : 'body:')
      .update(buffer)
      .digest('hex');
    const ext = image.slice(image.lastIndexOf('.')).toLowerCase();
    const cached = previous[image];
    // Reuse only when the source is unchanged AND the entry actually has
    // its dimensions and variants (guards against older cache entries) AND
    // every variant file still exists on disk.
    const cachedComplete =
      cached?.width > 0 &&
      cached.height > 0 &&
      typeof cached.animated === 'boolean' &&
      (!VARIANT_EXTS.has(ext) ||
        cached.animated ||
        ((cached.variants?.length ?? 0) > 0 &&
          cached.variants.every((v) =>
            fs.existsSync(path.join(publicDir, ...v.path.split('/'))),
          )));
    if (cached?.stamp === stamp && cachedComplete) {
      return cached;
    }

    const { width, height } = await sharp(buffer).metadata();
    const animated = await isAnimatedImage(buffer);
    const entry = {
      // A check may have computed new dimensions while older variants still
      // exist. Only a full encode is allowed to mark those bytes current.
      stamp: metadataOnly ? 'metadata-only' : stamp,
      size: buffer.length,
      mimeType: MIME[ext] ?? 'image/png',
      width,
      height,
      animated,
      variants: [],
    };
    if (VARIANT_EXTS.has(ext) && !animated) {
      const widths = [
        ...VARIANT_WIDTHS.filter((w) => w < width),
        Math.min(width, 1600),
      ];
      for (const w of [...new Set(widths)].toSorted((a, b) => a - b)) {
        // Dot-separated suffix — '@' (or other reserved chars) in asset
        // paths triggers workerd's URL normalization (307 to the
        // percent-encoded form) on every request.
        const variantPath = `/_opt${image.replace(/\.[^.]+$/, '')}.${w}.webp`;
        if (!metadataOnly) {
          const outPath = path.join(publicDir, ...variantPath.split('/'));
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          await sharp(buffer)
            .resize({ width: w })
            .webp({ quality: 80 })
            .toFile(outPath);
        }
        entry.variants.push({ w, path: variantPath });
      }
    }
    if (banners.has(image)) {
      const { base64 } = await getPlaiceholder(buffer, { size: 20 });
      entry.blurDataURL = base64;
    }
    return entry;
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(meta, null, 2)}\n`);
}

/**
 * Codepoints the Latin subset keeps: Basic Latin, Latin-1 Supplement, and the
 * typographic punctuation/symbols the pages actually reach for. Deliberately
 * wider than today's content (144 distinct codepoints across every page) so
 * ordinary new prose — accents, dashes, curly quotes, currency — can't fall
 * out of the subset. `ƒ` is the one glyph in use outside the two base blocks.
 */
const LATIN_SUBSET = (() => {
  let chars = '';
  for (let cp = 0x20; cp <= 0x7e; cp++) chars += String.fromCodePoint(cp);
  for (let cp = 0xa0; cp <= 0xff; cp++) chars += String.fromCodePoint(cp);
  return `${chars}ƒ‐‑‒–—‘’‚“”„†‡•…‰‹›⁄€™←↑→↓−×`;
})();

/**
 * Fixel is a Ukrainian typeface: each weight ships 302 Cyrillic codepoints of
 * the 954 it covers, and this site is English-only. Subsetting the build
 * output to Latin cuts the family from ~326KB to ~103KB — by a wide margin the
 * largest payload on any page.
 *
 * Runs on the build output rather than public/ so the licensed originals stay
 * intact in the repo, and the /fonts/* URLs never move. The flip side: those
 * URLs are not content-hashed, so widening LATIN_SUBSET changes the bytes
 * behind the same URL. public/_headers therefore caches /fonts/* for a day
 * with background revalidation instead of as immutable. Fails the build if a
 * page renders a glyph that Fixel covers but the subset drops, so new content
 * can't silently lose its typeface.
 */
function subsetFixelFonts() {
  return {
    name: 'subset-fixel-fonts',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const subsetFont = (await import('subset-font')).default;
        const fontkit = await import('fontkit');
        const fontsDir = fileURLToPath(new URL('fonts/', dir));
        if (!fs.existsSync(fontsDir)) {
          throw new Error(`subset-fixel-fonts: ${fontsDir} does not exist`);
        }
        const files = fs
          .readdirSync(fontsDir)
          .filter((f) => f.startsWith('FixelText') && f.endsWith('.woff2'));
        if (files.length === 0) {
          throw new Error('subset-fixel-fonts: no FixelText weights in output');
        }

        // Every codepoint the built pages render, minus markup and entities.
        const rendered = new Set();
        const walk = (d) => {
          for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, entry.name);
            if (entry.isDirectory()) walk(p);
            else if (entry.name.endsWith('.html')) {
              const text = fs
                .readFileSync(p, 'utf8')
                .replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
                .replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
                .replaceAll(/<[^>]+>/g, ' ')
                .replaceAll(/&[a-z]+;|&#\d+;/gi, ' ');
              for (const ch of text) rendered.add(ch.codePointAt(0));
            }
          }
        };
        walk(fileURLToPath(dir));

        const kept = new Set([...LATIN_SUBSET].map((ch) => ch.codePointAt(0)));
        const covered = new Set(
          fontkit.openSync(path.join(fontsDir, files[0])).characterSet,
        );
        // Glyphs Fixel has today and the pages use, but the subset would drop.
        // Anything Fixel never covered (box drawing, emoji) already falls back
        // to a system font, so it isn't a regression.
        const dropped = [...rendered].filter(
          (cp) => cp > 0x20 && covered.has(cp) && !kept.has(cp),
        );
        if (dropped.length > 0) {
          const list = dropped
            .map(
              (cp) =>
                `U+${cp.toString(16).toUpperCase().padStart(4, '0')} ${String.fromCodePoint(cp)}`,
            )
            .join(', ');
          throw new Error(
            `subset-fixel-fonts: content renders ${dropped.length} glyph(s) Fixel covers but the subset drops — ${list}. Add them to LATIN_SUBSET in astro.config.mjs.`,
          );
        }

        let before = 0;
        let after = 0;
        for (const file of files) {
          const full = path.join(fontsDir, file);
          const original = fs.readFileSync(full);
          const subset = await subsetFont(original, LATIN_SUBSET, {
            targetFormat: 'woff2',
          });
          fs.writeFileSync(full, subset);
          before += original.length;
          after += subset.length;
        }
        const pct = Math.round(100 - (after / before) * 100);
        logger.info(
          `Subset ${files.length} Fixel weights to Latin: ${(before / 1024).toFixed(1)}KB → ${(after / 1024).toFixed(1)}KB (-${pct}%)`,
        );
      },
    },
  };
}

await buildImageMeta();

// https://astro.build/config
export default defineConfig({
  site: 'https://charpeni.com',
  // Match the site's historical URL shape: no trailing slashes, and
  // directory-format output (blog/foo/index.html served at /blog/foo).
  // 'directory' is pinned explicitly — the Vercel adapter used to force it
  // silently, and Cloudflare's html_handling serves either shape, so without
  // the pin a config drift would reshape every URL's backing file.
  trailingSlash: 'never',
  build: { format: 'directory' },
  // Everything prerenders to static files except /api/latestPrs, which
  // opts out per-route (it proxies a feed at runtime, cached via the
  // Workers Cache API). The site uses no astro:assets (plain <img> from
  // public/) and no sessions — passthrough/false keep the generated
  // wrangler config free of IMAGES/KV bindings that would need
  // provisioning at deploy.
  adapter: cloudflare({ imageService: 'passthrough' }),
  session: false,
  redirects: {
    // Ported from next.config.js redirects().
    '/blog/enforce-best-practices-incrementally':
      '/blog/enforce-best-practices-incrementally-with-betterer',
    '/blog': '/',
    // next-sitemap emitted /sitemap.xml; @astrojs/sitemap emits
    // /sitemap-index.xml — keep the URL registered in search consoles alive.
    '/sitemap.xml': '/sitemap-index.xml',
    // The icons live under /static/favicons/ and every page links them from
    // its <head>. Clients that never read that HTML ask for the conventional
    // root path instead — feed readers, link unfurlers, a browser tab showing
    // rss.xml or a .md file — and used to get the 404 page.
    '/favicon.ico': '/static/favicons/favicon.ico',
  },
  integrations: [
    mdx(),
    // Page partials (/blog/[slug]/content, /partials/*) are window-content
    // channels for the terminal, not documents — keep them out of the
    // sitemap (robots.txt disallows them too). The same for the files of reader
    // mode, which the worker serves at the address of the page. The legal pages
    // are noindex at the page level, so they're omitted here to keep both
    // signals consistent (next-sitemap.config.js parity).
    sitemap({
      filter: (page) =>
        !page.includes('/partials/') &&
        !/^\/reader(?:\/|$)/.test(new URL(page).pathname) &&
        !/\/blog\/[^/]+\/content/.test(page) &&
        !page.includes('/disclaimer') &&
        !page.includes('/privacy-policy'),
      serialize: (item) => {
        const pathname = decodeURI(new URL(item.url).pathname);
        // Priority is a relative crawl-budget hint: homepage > posts > rest.
        let priority = 0.7;
        if (pathname === '/') priority = 1;
        else if (pathname.startsWith('/blog/')) priority = 0.8;
        return {
          ...item,
          lastmod: lastmodByPath.get(pathname),
          changefreq: pathname.startsWith('/blog/') ? 'monthly' : 'weekly',
          priority,
        };
      },
    }),
    // React powers islands only: the terminal window manager and Sandpack.
    // Content never depends on it.
    react(),
    subsetFixelFonts(),
  ],
  markdown: {
    // The site predates Astro's built-in highlighting and has a bespoke
    // Shiki setup (dual theme + Twoslash + three custom transformers, ported
    // verbatim from the Next.js utils/mdx.ts) — disable the built-in and
    // run the full custom rehype chain instead.
    syntaxHighlight: false,
    // Sätteri is Astro's default Markdown processor, and since @astrojs/mdx 8
    // it compiles .mdx files too. It can't run remark/rehype plugins, so pin
    // the remark/rehype pipeline the custom chain above is written for.
    processor: unified({
      // The Next.js pipeline (utils/mdx.ts) ran no remark plugins, so GFM
      // extensions (bare-URL autolinking, tables, strikethrough) and
      // SmartyPants curly-quote/dash substitution were both OFF. Astro
      // enables both by default; leaving them on silently rewrites every
      // already-published post's rendered output (straight → curly quotes,
      // etc.). Pin them off to keep 1:1 parity with the old rendered HTML.
      gfm: false,
      smartypants: false,
      remarkPlugins: [remarkPreserveCodeMeta],
      rehypePlugins,
    }),
  },
  vite: {
    plugins: [tailwindcss()],
    // Pre-bundle the passthrough image service: on a cold cache Vite
    // discovers it mid-boot and triggers a reload the Cloudflare dev
    // runner doesn't survive.
    optimizeDeps: { include: ['astro/assets/services/noop'] },
    server: {
      // Extra hostnames for reverse-proxied dev setups, comma-separated
      // (e.g. DEV_ALLOWED_HOSTS=dev.example.local pnpm dev).
      allowedHosts: process.env.DEV_ALLOWED_HOSTS?.split(',') ?? [],
    },
  },
});
