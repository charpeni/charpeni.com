const GISCUS_ORIGIN = 'https://giscus.app';

// Every client also listens to the comments of the other posts, and would give
// its own the height of theirs. This listener is there before them.
window.addEventListener('message', (event) => {
  const height = event.data?.giscus?.resizeHeight;
  if (event.origin !== GISCUS_ORIGIN || !height) return;
  event.stopImmediatePropagation();
  for (const frame of document.querySelectorAll<HTMLIFrameElement>(
    'iframe.giscus-frame',
  )) {
    if (frame.contentWindow === event.source) {
      frame.style.height = `${height}px`;
    }
  }
});

/** Loads the comments of a post into the element with its `data-giscus-term`. */
export function mountGiscus(host: HTMLElement, theme: string) {
  const script = document.createElement('script');
  script.src = `${GISCUS_ORIGIN}/client.js`;
  script.async = true;
  script.crossOrigin = 'anonymous';
  const options = {
    'repo': 'charpeni/charpeni.com',
    'repo-id': 'MDEwOlJlcG9zaXRvcnkzNjk2Nzk2MDA=',
    'category': 'Comments',
    'category-id': 'DIC_kwDOFgjc8M4Cg1r7',
    'mapping': 'specific',
    'term': host.dataset.giscusTerm ?? '',
    'reactions-enabled': '1',
    'emit-metadata': '0',
    'input-position': 'top',
    theme,
    'lang': 'en',
    'loading': 'lazy',
  };
  for (const [name, value] of Object.entries(options)) {
    script.setAttribute(`data-${name}`, value);
  }
  // Its client uses the first .giscus on the page, or adds one next to its own
  // script. More than one post can be open, so once the comments of a post are
  // in place, keep the client of the next post from finding them.
  script.addEventListener('load', () => {
    host.querySelector('.giscus')?.classList.remove('giscus');
  });
  host.appendChild(script);
}
