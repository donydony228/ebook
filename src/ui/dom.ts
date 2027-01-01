type Child = Node | string | null | undefined | false;

/** 建立元素。字串一律當純文字，不解析 HTML。 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & {
    attrs?: Record<string, string>;
  } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const { attrs = {}, ...rest } = props;
  const el = Object.assign(document.createElement(tag), rest);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(
    ...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false),
  );
  return el;
}

const PATHS = {
  back: 'M15 5l-7 7 7 7',
  book: 'M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zM12 6v14',
  cloud: 'M7 18h10a4 4 0 00.5-8A6 6 0 006 9.5 4.3 4.3 0 007 18zM12 10v5M10 13l2 2 2-2',
  close: 'M6 6l12 12M18 6L6 18',
  down: 'M6 9l6 6 6-6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3',
  more: 'M5 11.5a.5.5 0 100 1 .5.5 0 000-1M12 11.5a.5.5 0 100 1 .5.5 0 000-1M19 11.5a.5.5 0 100 1 .5.5 0 000-1',
  next: 'M5 12h14M13 6l6 6-6 6',
  offline: 'M8.5 7a6 6 0 019 3 4 4 0 012.3 6.8M16 18H7a4.3 4.3 0 01-1-8.5M4 4l16 16',
  page: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5l11 7-11 7z',
  plus: 'M12 5v14M5 12h14',
  previous: 'M19 12H5M11 6l-6 6 6 6',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5',
  settings:
    'M4 7h10M18 7h2M4 17h2M10 17h10M14 7a2 2 0 104 0 2 2 0 10-4 0M6 17a2 2 0 104 0 2 2 0 10-4 0',
  sync: 'M5 11a7 7 0 0112-4l2 2M19 5v4h-4M19 13a7 7 0 01-12 4l-2-2M5 19v-4h4',
  synced: 'M7 18h10a4 4 0 00.5-8A6 6 0 006 9.5 4.3 4.3 0 007 18zM9 13.5l2 2 4-4',
  text: 'M3 18l5-12 5 12M5 14h6M21 11v7M21 14.5a3 3 0 11-6 0 3 3 0 016 0',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  warning: 'M12 4l9 16H3zM12 10v4M12 17h.01',
} as const;
export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
