/** What a copy button shows, before and after copying. */
export const COPY_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
export const CHECK_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

/** The source of a code block, without what Twoslash adds to show types. */
export function sourceOf(pre: Element): string {
  const source = pre.querySelector('.twoslash-copy-source');
  if (source) return source.textContent;
  const copy = pre.cloneNode(true) as Element;
  for (const line of copy.querySelectorAll('.twoslash-meta-line')) {
    line.replaceWith('\n');
  }
  return copy.textContent;
}

/**
 * Copies, with a graceful fallback: navigator.clipboard only exists in secure
 * contexts (HTTPS / localhost), so on plain-HTTP dev origins (custom hostnames
 * aren't secure contexts) it's undefined — fall back to a hidden-textarea
 * execCommand('copy'). Production is HTTPS and takes the first path.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
