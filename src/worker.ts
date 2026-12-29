import { handle } from '@astrojs/cloudflare/handler';

// Relative import on purpose: tests/acceptHeader.test.mjs imports the same
// module through Node's type stripping, which resolves no `@/` aliases.
import { preferredFormat } from './utils/acceptHeader';

/**
 * Custom worker entry: the adapter's `handle`, with two choices in front of it.
 * `Accept: text/markdown` gets a page as Markdown (acceptmarkdown.com), and the
 * `retro-os=0` cookie gets it in reader mode, from src/pages/reader. Wired up
 * via `main` in wrangler.jsonc. Only the paths in assets.run_worker_first, and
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

// In reader mode, this page goes out with a 404 only. See src/pages/reader.
const NOT_FOUND = '/not-found';

// The first one, like document.cookie readers: a browser can send two.
const MODE_COOKIE_RE = /(?:^|;\s*)retro-os=([^;]*)/;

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

/** Tells caches that another format or mode can be asked for here. */
function varied(response: Response): Response {
  // Re-wrapped: the headers of a fetched response are immutable.
  const copy = new Response(response.body, response);
  copy.headers.append('Vary', 'Accept, Cookie');
  return copy;
}

/** Remembers the mode, and sends the browser to the page in that mode. */
function switchMode(mode: 'reader' | 'terminal', url: URL): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: url.href,
      'Set-Cookie': `retro-os=${mode === 'reader' ? 0 : 1}; Path=/; Max-Age=31536000; SameSite=Lax`,
      'Cache-Control': 'no-store',
    },
  });
}

/** The mode that the form of the switch asks for. It posts to its own page. */
async function postedMode(request: Request) {
  const [type] = (request.headers.get('Content-Type') ?? '').split(';');
  if (
    request.method !== 'POST' ||
    type !== 'application/x-www-form-urlencoded'
  ) {
    return undefined;
  }
  const mode = (await request.clone().formData()).get('mode');
  return mode === 'reader' || mode === 'terminal' ? mode : undefined;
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
    const url = new URL(request.url);
    const { origin, pathname } = url;

    const isRead = ['GET', 'HEAD'].includes(request.method);
    const format = isRead
      ? preferredFormat(request.headers.get('Accept'))
      : 'html';
    const markdownPath = markdownPathFor(pathname);
    // The rest is the same for everyone: the API, what the terminal fetches for
    // its windows, and files such as the feed. No page has an escaped character
    // or a double slash in its address.
    const isPage =
      !/^\/(?:api|partials)\/|^\/blog\/[^/]+\/content\/?$|[.%]|\/\//.test(
        pathname,
      );

    if (isPage) {
      const mode = await postedMode(request);
      if (mode) return switchMode(mode, url);
      // Old links to the terminal.
      if (isRead && /^(?:1|true)$/.test(url.searchParams.get('retro') ?? '')) {
        url.searchParams.delete('retro');
        return switchMode('terminal', url);
      }
    }

    // Reader mode has its pages under /reader, but no address of its own.
    const [, publicPath] = pathname.match(/^\/reader(\/.*|)$/) ?? [];
    if (publicPath !== undefined) {
      return Response.redirect(`${origin}${publicPath}${url.search}`, 308);
    }

    // `handle` asks the asset layer for the URL only. With the whole request,
    // it does what it does without a worker: redirects, 304, 405 and the
    // headers of public/_headers. A copy, because a body can be sent only once.
    const serve = async (original: Request): Promise<Response> => {
      const asset = await env.ASSETS.fetch(original.clone());
      return asset.status === 404 ? handle(original, env, ctx) : asset;
    };

    const [, mode] = request.headers.get('Cookie')?.match(MODE_COOKIE_RE) ?? [];
    const isReader = isRead && format === 'html' && mode === '0';
    const readerPage = async (path: string, init?: Request) => {
      const inner = new Request(new URL(`/reader${path}`, origin), init);
      // The dev server has no files yet: `handle` renders the page.
      const page = await (import.meta.env.DEV
        ? serve(inner)
        : env.ASSETS.fetch(inner));
      // Only for this reader: a shared cache must not keep it for the others.
      const headers = new Headers(page.headers);
      headers.set('Cache-Control', 'private, max-age=0, must-revalidate');
      return new Response(page.body, { status: page.status, headers });
    };

    if (isReader && isPage && pathname !== NOT_FOUND) {
      const page = await readerPage(pathname.replace(/^\/$/, ''), request);
      // Anything else, such as a redirect, is the same in both modes.
      if (page.ok || page.status === 304) return varied(page);
    }

    if (markdownPath && format === 'markdown') {
      const markdown = await serve(
        new Request(new URL(markdownPath, origin), request),
      );
      if (markdown.status !== 404) return varied(markdown);
    }

    const response = await serve(request);
    if (response.status === 404) {
      if (format === 'markdown') {
        const body = notFoundBody(origin);
        return varied(replacePage(response, 404, 'text/markdown', body));
      }
      const page = isReader ? await readerPage(NOT_FOUND) : response;
      const { headers } = page;
      return varied(new Response(page.body, { status: 404, headers }));
    }
    if (
      format === 'none' &&
      markdownPath &&
      (response.ok || response.status === 304)
    ) {
      return varied(
        replacePage(
          response,
          406,
          'text/plain',
          notAcceptableBody(`${origin}${pathname}`, `${origin}${markdownPath}`),
        ),
      );
    }
    return isPage ? varied(response) : response;
  },
};

export default worker;
