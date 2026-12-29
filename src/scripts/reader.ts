import { copyText, sourceOf } from './copyCode';
import { mountGiscus } from './giscus';
import { restorePlace } from './readingPlace';

/** What a post in reader mode gains with JavaScript. It reads fine without. */

// In the terminal, the link of a heading is an icon next to it, for a mouse
// only. Here it is the heading itself.
for (const link of document.querySelectorAll('.content-header > a')) {
  link.removeAttribute('aria-hidden');
  link.removeAttribute('tabindex');
  const text = [...(link.parentElement?.childNodes ?? [])];
  link.replaceChildren(...text.filter((node) => node !== link));
}

for (const pre of document.querySelectorAll('.prose pre')) {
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

const comments = document.querySelector<HTMLDetailsElement>('.comments');
const host = comments?.querySelector<HTMLElement>('[data-giscus-term]');
if (comments && host) {
  const load = () => {
    if (!comments.open) return;
    comments.removeEventListener('toggle', load);
    mountGiscus(host, 'preferred_color_scheme');
  };
  comments.addEventListener('toggle', load);
  // They can be open already, before this script arrives.
  load();
}

if (document.querySelector('[data-formatter-install]')) {
  void import('./formatterInstall').then(({ enhanceFormatterInstall }) =>
    enhanceFormatterInstall(document),
  );
}
