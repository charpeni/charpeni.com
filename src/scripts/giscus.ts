/** Loads the comments of a post into the element with its `data-giscus-term`. */
export function mountGiscus(host: HTMLElement, theme: string) {
  const script = document.createElement('script');
  script.src = 'https://giscus.app/client.js';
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
  host.appendChild(script);
}
