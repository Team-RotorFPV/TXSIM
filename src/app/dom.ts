import { createElement, type IconNode } from 'lucide';

type Props = Record<string, string | number | boolean | EventListener | undefined>;

/** Builds an element. `on...` props are listeners, `true` is a bare attribute. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  element.append(...children);
  return element;
}

export function icon(node: IconNode): SVGElement {
  return createElement(node, { 'stroke-width': 1.5, 'aria-hidden': 'true', class: 'icon' });
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html has no #${id}`);
  return element as T;
}

/** Settings are a convenience. Blocked storage must not break the app. */
export function readSetting(name: string): string | null {
  try {
    return localStorage.getItem(`txsim.${name}`);
  } catch {
    return null;
  }
}

export function writeSetting(name: string, value: string): void {
  try {
    localStorage.setItem(`txsim.${name}`, value);
  } catch {
    // The choice still holds until the page closes.
  }
}

/**
 * A click with the mouse leaves focus behind, and then Enter would press that
 * button again instead of the radio's wheel. Keyboard users keep their focus.
 */
export function dropFocusAfterPointer(root: HTMLElement): void {
  root.addEventListener('pointerup', (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('.sitl-popover, dialog, input, select, textarea')) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        !active.closest('.sitl-popover, dialog') &&
        !active.matches('input, select, textarea')
      ) {
        active.blur();
      }
    });
  });
}
