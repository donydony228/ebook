import type { TocEntry } from '../shared/book';
import type { TextPosition } from './reader';
import { emptyState, h, openSheet } from './ui';

const isAfter = (a: TextPosition, b: TextPosition) =>
  (a.chapter - b.chapter || a.block - b.block || a.offset - b.offset) > 0;

/** 開啟目錄面板並捲到目前章節。回傳關閉函式。 */
export function openToc(options: {
  toc: TocEntry[];
  position: TextPosition;
  onSelect: (target: TextPosition) => void;
}): () => void {
  let current: { target: TextPosition; el: HTMLElement } | undefined;
  const items = options.toc.flatMap(({ title, depth, target }) => {
    if (target.kind !== 'text') return []; // 原頁模式由 TASK-035 處理
    const el = h(
      'button',
      {
        type: 'button',
        className: 'toc__item',
        onclick: () => {
          close();
          options.onSelect(target);
        },
      },
      title,
    );
    el.style.setProperty('--depth', `${depth}`);
    // 目錄不一定依內文順序排列；位置相同時取較後面的，也就是較深的一層
    if (!isAfter(target, options.position) && !(current && isAfter(current.target, target)))
      current = { target, el };
    return h('li', {}, el);
  });
  const close = openSheet({
    title: '目錄',
    content: [
      items.length
        ? h('ul', { className: 'toc', attrs: { role: 'list' } }, ...items)
        : emptyState({
            icon: 'list',
            title: '這本書沒有目錄',
            body: '檔案裡找不到章節標題，請直接翻頁閱讀。',
          }),
    ],
  });
  if (current) {
    current.el.ariaCurrent = 'true';
    current.el.focus({ preventScroll: true });
    current.el.scrollIntoView({ block: 'center' });
  }
  return close;
}
