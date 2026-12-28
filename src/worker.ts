import { handle } from '@astrojs/cloudflare/handler';

// Relative import on purpose: tests/acceptHeader.test.mjs imports the same
// module through Node's type stripping, which resolves no `@/` aliases.
import { preferredFormat } from './utils/acceptHeader';

/**
 * Custom worker entry: the adapter's `handle`, with `Accept: text/markdown`
 * content negotiation (acceptmarkdown.com) in front of it. Wired up via
 * `main` in wrangler.jsonc. Only the paths in assets.run_worker_first, and
 * those without a static file, reach it.
 */

// Minimal structural types: @cloudflare/workers-types isn't a dependency of
// this repo, and handle()'s ambient parameter types are ignored under
// skipLibCheck anyway.
type Env = {
  ASSETS: { fetch(request: Request): Promise<Response> };
};
type Ctx = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

// Every post slug is kebab-case; anything else under /blog/ has a single
// representation, or redirects.
const BLOG_SLUG_RE = /^\/blog\/[a-z0-9-]+$/;

function markdownPathFor(pathname: string): string | undefined {
  if (pathname === '/') return '/index.md';
  if (BLOG_SLUG_RE.test(pathname)) return `${pathname}.md`;
  return undefined;
}

function notFoundBody(origin: string): string {
  return `# 404 — Page Not Found

Nothing lives at this URL. Useful places to look instead:

- [Homepage](${origin}/) — markdown at [/index.md](${origin}/index.md)
- [llms.txt](${origin}/llms.txt) — index of every post with summaries and markdown URLs
- [llms-full.txt](${origin}/llms-full.txt) — every post in a single file
- [Sitemap](${origin}/sitemap-index.xml)
- [RSS feed](${origin}/blog/rss.xml)

Blog posts live at \`/blog/{slug}\` (markdown at \`/blog/{slug}.md\`).
`;
}

function notAcceptableBody(html: string, markdown: string): string {
  return `406 Not Acceptable

Available representations:

- text/html: ${html}
- text/markdown: ${markdown}
`;
}

/** Tells caches that another `Accept` can get another response here. */
function varyByAccept(response: Response): Response {
  // Re-wrapped: the headers of a fetched response are immutable.
  const varied = new Response(response.body, response);
  varied.headers.append('Vary', 'Accept');
  return varied;
}

/**
 * Text instead of the page that the site has for this request. It keeps the
 * headers that public/_headers gave to the page, such as the security ones.
 */
function replacePage(
  page: Response,
  status: number,
  contentType: string,
  body: string,
): Response {
  const headers = new Headers(page.headers);
  headers.set('Content-Type', `${contentType}; charset=utf-8`);
  for (const name of ['Cache-Control', 'Content-Length', 'ETag']) {
    headers.delete(name);
  }
  return new Response(body, { status, headers });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const { origin, pathname } = new URL(request.url);
    const format = ['GET', 'HEAD'].includes(request.method)
      ? preferredFormat(request.headers.get('Accept'))
      : 'html';
    const markdownPath = markdownPathFor(pathname);

    // `handle` asks the asset layer for the URL only. With the whole request,
    // it does what it does without a worker: redirects, 304, 405 and the
    // headers of public/_headers. A copy, because a body can be sent only once.
    const serve = async (original: Request): Promise<Response> => {
      const asset = await env.ASSETS.fetch(original.clone());
      return asset.status === 404 ? handle(original, env, ctx) : asset;
    };

    if (markdownPath && format === 'markdown') {
      const markdown = await serve(
        new Request(new URL(markdownPath, origin), request),
      );
      if (markdown.status !== 404) return varyByAccept(markdown);
    }

    const response = await serve(request);
    if (response.status === 404) {
      return varyByAccept(
        format === 'markdown'
          ? replacePage(response, 404, 'text/markdown', notFoundBody(origin))
          : response,
      );
    }
    if (!markdownPath) return response;
    if (format === 'none' && (response.ok || response.status === 304)) {
      return varyByAccept(
        replacePage(
          response,
          406,
          'text/plain',
          notAcceptableBody(`${origin}${pathname}`, `${origin}${markdownPath}`),
        ),
      );
    }
    return varyByAccept(response);
  },
};

export default worker;
