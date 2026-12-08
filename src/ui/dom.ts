/**
 * Tiny DOM builder. Strings passed as children always become text nodes, so
 * untrusted text (player names from the network) can never be parsed as HTML.
 */

export type Child = Node | string | number | null | undefined | false;
export type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') {
      el.className = String(value);
    } else if (key === 'text') {
      el.textContent = String(value);
    } else if (key === 'testid') {
      el.setAttribute('data-testid', String(value));
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: (Child | Child[])[]): void {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
}

/** Remove every child of `el`. */
export function clear(el: Node): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Remember which data-testid element had focus so a full re-render can restore it. */
export interface FocusSnapshot {
  testid: string;
  start: number | null;
  end: number | null;
}

export function captureFocus(root: HTMLElement): FocusSnapshot | null {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !root.contains(active)) return null;
  const testid = active.getAttribute('data-testid');
  if (!testid) return null;
  let start: number | null = null;
  let end: number | null = null;
  if (active instanceof HTMLInputElement) {
    try {
      start = active.selectionStart;
      end = active.selectionEnd;
    } catch {
      /* not a text input */
    }
  }
  return { testid, start, end };
}

export function restoreFocus(root: HTMLElement, snap: FocusSnapshot | null): void {
  if (!snap) return;
  const el = root.querySelector<HTMLElement>(`[data-testid="${snap.testid}"]`);
  if (!el) return;
  el.focus();
  if (el instanceof HTMLInputElement && snap.start !== null) {
    try {
      el.setSelectionRange(snap.start, snap.end ?? snap.start);
    } catch {
      /* ignore */
    }
  }
}
