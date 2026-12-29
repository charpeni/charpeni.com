/**
 * Keeps the reader's place in a post when they switch from the terminal to
 * reader mode, which reloads the page. (The way back is at the top of the
 * page, so there is no place to keep.) The modes set the text in different
 * sizes, so the place is the block at the top of the view, and how far down
 * that block it is.
 */

type Place = { block: number; progress: number; hash: string };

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
    const progress = Math.min(1, (top - rect.top) / rect.height);
    place = { block, progress, hash: location.hash };
  }
  // In the history entry, so that only a reload of this page finds it, and not
  // a later visit when this reload is cancelled. Still in the title, there is no
  // place, because the next page starts there anyway.
  history.replaceState(
    { ...history.state, readingPlace: place },
    '',
    // Safari would scroll to the heading in the address, so that waits.
    place ? location.pathname + location.search : undefined,
  );
}

export function restorePlace() {
  const place: Place | null | undefined = history.state?.readingPlace;
  if (!place) return;
  history.replaceState(null, '');
  const el = blocksOf(document)[place.block];
  if (!el) return;

  // Until the reader does something. The position can't tell, because browsers
  // change it too when the page gets shorter while it loads.
  let isReading = false;
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(type, () => (isReading = true), { once: true });
  }
  const goToPlace = () => {
    // With a heading in the address, they followed a link to it.
    if (isReading || location.hash) return;
    const rect = el.getBoundingClientRect();
    window.scrollBy({
      top: rect.top + rect.height * place.progress,
      // The page scrolls smoothly by default.
      behavior: 'instant',
    });
  };
  goToPlace();
  // The text still moves, because reader mode's own font arrives later. The
  // browser would correct for that too, but Safari goes too far, so that is off
  // until the page has loaded.
  const { style } = document.documentElement;
  style.overflowAnchor = 'none';
  void document.fonts.ready.then(goToPlace);

  // The Tab key continues from here. Otherwise it goes to the first button of
  // the page, and scrolls back up to it. A passage isn't a control, so it
  // doesn't get a focus ring.
  if (!el.hasAttribute('tabindex')) {
    el.tabIndex = -1;
    el.style.outline = 'none';
  }
  el.focus({ preventScroll: true });

  // Right after the load event, Chrome and Safari would scroll to where the
  // previous page was: the top. The setting is part of the history entry, so it
  // is only on for that moment, when no other entry can get it.
  window.addEventListener('load', () => {
    history.scrollRestoration = 'manual';
    setTimeout(() => {
      history.scrollRestoration = 'auto';
      goToPlace();
      style.overflowAnchor = '';
      if (place.hash && !location.hash) {
        history.replaceState(null, '', place.hash);
      }
    });
  });
}
