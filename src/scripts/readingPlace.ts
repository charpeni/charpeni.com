/**
 * Keeps the reader's place in a post when they switch from the terminal to
 * reader mode, which reloads the page. (The way back is at the top of the
 * page, so there is no place to keep.) The modes set the text in different
 * sizes, so the place is the block at the top of the view, and how far down
 * that block it is.
 */

type Place = { block: number; progress: number };

/** The parts of a post, which are the same in both modes. */
function blocksOf(root: ParentNode): NodeListOf<HTMLElement> {
  return root.querySelectorAll(
    '.retro-terminal-prose > *, .retro-terminal-comments',
  );
}

/** Call it right before the reload, with the scroller of the post that the
 * address is about. */
export function savePlace(scroller: Element) {
  const { top } = scroller.getBoundingClientRect();
  let place: Place | null = null;
  for (const [block, el] of blocksOf(scroller).entries()) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0) continue;
    if (rect.top > top) break;
    place = { block, progress: Math.min(1, (top - rect.top) / rect.height) };
  }
  // Still in the title, and the next page starts there anyway.
  if (!place) return;
  // In the history entry, so that only a reload of this page finds it, and not
  // a later visit when this reload is cancelled.
  history.replaceState({ ...history.state, readingPlace: place }, '');
}

function resetScrollRestoration() {
  history.scrollRestoration = 'auto';
}

export function restorePlace() {
  const place: Place | undefined = history.state?.readingPlace;
  if (!place) return;
  history.replaceState(null, '');
  const el = blocksOf(document)[place.block];
  if (!el) return;

  const goToPlace = () => {
    const rect = el.getBoundingClientRect();
    window.scrollBy({
      top: rect.top + rect.height * place.progress,
      // The page scrolls smoothly by default.
      behavior: 'instant',
    });
  };
  goToPlace();
  // The Tab key continues from here. Otherwise it goes to the first button of
  // the page, and scrolls back up to it. A passage isn't a control, so it
  // doesn't get a focus ring.
  if (!el.hasAttribute('tabindex')) {
    el.tabIndex = -1;
    el.style.outline = 'none';
  }
  el.focus({ preventScroll: true });

  // Reader mode's own font can arrive later, and moves the text. Browsers with
  // scroll anchoring follow it, and the reader can have scrolled by then.
  const { scrollY } = window;
  void document.fonts.ready.then(() => {
    if (window.scrollY === scrollY) goToPlace();
  });

  // Right after the load event, the browser would scroll to where the previous
  // page was: the top. Only then, because this setting also covers Back.
  history.scrollRestoration = 'manual';
  window.addEventListener('load', () => setTimeout(resetScrollRestoration));
  window.addEventListener('pagehide', resetScrollRestoration);
}
