import { copyText, sourceOf } from './copyCode';
import { mountGiscus } from './giscus';
import { restorePlace } from './readingPlace';

/** What a post in reader mode gains with JavaScript. It reads fine without. */

// In the terminal, the link of a heading is an icon next to it, for a mouse
// only. Here it is the heading itself, unless that has a link of its own.
for (const heading of document.querySelectorAll('.content-header')) {
  const [link, other] = heading.querySelectorAll('a');
  if (!link || other) continue;
  link.removeAttribute('aria-hidden');
  link.removeAttribute('tabindex');
  link.replaceChildren(...[...heading.childNodes].filter((n) => n !== link));
}

const wrap = (el: Element, className: string): HTMLElement => {
  const wrapper = document.createElement('div');
  wrapper.className = className;
  el.replaceWith(wrapper);
  wrapper.append(el);
  return wrapper;
};

for (const table of document.querySelectorAll('.prose > table')) {
  // Wide ones scroll, also with the keyboard.
  wrap(table, 'table').tabIndex = 0;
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
  wrap(pre, 'copyable').prepend(button);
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
