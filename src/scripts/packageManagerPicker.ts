/**
 * The package manager picker of the project windows. A choice applies to every
 * window, and to the next visits.
 */
import { COPY_ICON } from '@/scripts/copyCode';

const STORAGE_KEY = 'package-manager:v1';

/** Kept here too, for browsers that don't allow storage. */
let chosen: string | null = null;

/** Shows the commands of the chosen package manager in `root`. */
export function applyPackageManager(root: ParentNode) {
  if (chosen === null) {
    try {
      chosen = localStorage.getItem(STORAGE_KEY);
    } catch {
      /* private mode */
    }
  }
  for (const picker of root.querySelectorAll('[data-package-manager]')) {
    const input = [...picker.querySelectorAll('input')].find(
      ({ value }) => value === chosen,
    );
    const command = picker.querySelector('[data-package-command]');
    if (!input || !command) continue;
    input.checked = true;
    command.textContent = input.dataset.command ?? '';
    // It can still confirm that the previous command was copied.
    const copyButton = picker.querySelector('.copy-code-button');
    if (copyButton) copyButton.innerHTML = COPY_ICON;
  }
}

export function choosePackageManager(manager: string, root: ParentNode) {
  chosen = manager;
  try {
    localStorage.setItem(STORAGE_KEY, manager);
  } catch {
    /* private mode */
  }
  applyPackageManager(root);
}
