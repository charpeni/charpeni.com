import { copyText, sourceOf } from './copyCode';
import { mountGiscus } from './giscus';
import { restorePlace } from './readingPlace';

/** What a post in reader mode gains with JavaScript. It reads fine without. */

for (const pre of document.querySelectorAll('pre.shiki')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    const copied = await copyText(sourceOf(pre));
    button.textContent = copied ? 'Copied' : 'Not copied';
    setTimeout(() => (button.textContent = 'Copy'), 2000);
  });
  const block = document.createElement('div');
  block.className = 'copyable';
  pre.replaceWith(block);
  block.append(button, pre);
}

restorePlace();

document.querySelector('.comments')?.addEventListener(
  'toggle',
  () => {
    const host = document.querySelector<HTMLElement>('[data-giscus-term]');
    if (host) mountGiscus(host, 'preferred_color_scheme');
  },
  { once: true },
);

if (document.querySelector('[data-formatter-install]')) {
  void import('./formatterInstall').then(({ enhanceFormatterInstall }) =>
    enhanceFormatterInstall(document),
  );
}
