// rehype-callouts ships its theme stylesheets behind extensionless package
// exports, so Astro's `*.css` module declaration doesn't match them and
// TypeScript's `noUncheckedSideEffectImports` (on by default since 6.0)
// rejects the import in BaseLayout.astro.
declare module 'rehype-callouts/theme/obsidian';

interface Window {
  /** Set in src/pages/reader/blog/[slug].astro, for readingPlace.ts. */
  __hasMovedOn?: boolean;
  /** Set in desktopManager.ts, for the browser checks. */
  __osReady?: boolean;
}
