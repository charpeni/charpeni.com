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
