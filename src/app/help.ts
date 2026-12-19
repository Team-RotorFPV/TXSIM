import { h } from './dom.ts';
import { KEY_HELP } from './keyboard.ts';

/** Fills the help dialog from the same table the key bindings are written by. */
export function buildHelp(dialog: HTMLDialogElement): void {
  const groups = KEY_HELP.map(({ title, rows }) =>
    h(
      'section',
      {},
      h('h3', {}, title),
      h(
        'dl',
        {},
        ...rows.flatMap(({ keys, text }) => [
          h('dt', {}, ...keys.map((key) => h('kbd', {}, key))),
          h('dd', {}, text),
        ]),
      ),
    ),
  );
  dialog.querySelector('.help-groups')!.replaceChildren(...groups);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}
