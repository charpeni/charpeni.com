/**
 * Keeps the reader's place in a post when they switch from the terminal to
 * reader mode, which reloads the page. (The way back is at the top of the
 * page, so there is no place to keep.) The modes set the text in different
 * sizes, so the place is the block at the top of the view, and how far down
 * that block it is.
 */

const PLACE_KEY = 'retro-reading-place:v1';

type Place = { path: string; block: number; progress: number };

/** The parts of a post, which are the same in both modes. */
function blocksOf(root: ParentNode): NodeListOf<Element> {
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
    const progress = Math.min(1, (top - rect.top) / rect.height);
    place = { path: location.pathname, block, progress };
  }
  // Still in the title, and the next page starts there anyway.
  if (!place) return;
  try {
    sessionStorage.setItem(PLACE_KEY, JSON.stringify(place));
    // Or the browser scrolls the next page to where this one was: the top.
    history.scrollRestoration = 'manual';
  } catch {
    /* private mode */
  }
}

export function restorePlace() {
  let place: Place | null = null;
  try {
    place = JSON.parse(sessionStorage.getItem(PLACE_KEY) ?? 'null');
    sessionStorage.removeItem(PLACE_KEY);
  } catch {
    /* private mode */
  }
  if (place?.path !== location.pathname) return;
  const { block, progress } = place;
  const goToPlace = () => {
    const rect = blocksOf(document)[block]?.getBoundingClientRect();
    if (!rect) return;
    window.scrollBy({
      top: rect.top + rect.height * progress,
      // The page scrolls smoothly by default.
      behavior: 'instant',
    });
  };
  goToPlace();
  // Reader mode's own font can arrive later, and moves the text. Browsers with
  // scroll anchoring follow it, and the reader can have scrolled by then.
  const { scrollY } = window;
  void document.fonts.ready.then(() => {
    if (window.scrollY === scrollY) goToPlace();
  });
  // Back to normal, once the browser is past the point where it would scroll:
  // right after the load event.
  window.addEventListener('load', () => {
    setTimeout(() => {
      history.scrollRestoration = 'auto';
    });
  });
}
