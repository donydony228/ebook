import type { Book } from '../shared/book';
import './import-panel.css';
import { importBook, type Parsers } from './import';
import type { createStorage } from './storage';
import { button, h, icon, progressBar } from './ui';

interface Item {
  file: File;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  controller: AbortController;
  row: HTMLLIElement;
}

const ACCEPT = '.pdf,.epub,.txt,.text,.md,.markdown';
const warnBeforeLeaving = (e: Event) => e.preventDefault();

/**
 * 拖放區與逐本進度。拖到視窗任何位置都會匯入，
 * 否則放偏時瀏覽器會改為開啟該檔案而離開頁面。
 */
export function importPanel(options: {
  storage: Pick<ReturnType<typeof createStorage>, 'saveBook'>;
  parsers: Parsers;
  onImported: (book: Book) => void;
}) {
  let items: Item[] = [];
  let running = false;

  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true });
  input.addEventListener('change', () => {
    add([...(input.files ?? [])]);
    input.value = ''; // 之後才能再選同一個檔案
  });
  const choose = () => input.click();
  const drop = h(
    'button',
    { type: 'button', className: 'drop', onclick: choose },
    icon('upload'),
    h('b', {}, '拖放書檔到這裡'),
    h('span', { className: 'text-sub' }, '或點一下選擇檔案'),
  );
  const heading = h('h2', {});
  const list = h('ul', { attrs: { role: 'list' } });
  const queue = h('div', { className: 'queue', hidden: true }, heading, list);
  const announcer = h('p', { className: 'sr-only', role: 'status' });

  function show(item: Item, state: Item['state'], reason = '') {
    item.state = state;
    const { name } = item.file;
    const progress = state === 'running' ? progressBar(name, 0) : undefined;
    const label = {
      waiting: '等候中',
      running: '',
      done: '已匯入',
      failed: `匯入失敗：${reason}`,
      cancelled: '已取消',
    }[state];
    const hadFocus = item.row.contains(document.activeElement);
    item.row.dataset.state = state;
    item.row.replaceChildren(
      progress?.el ??
        h('div', {}, h('p', {}, name), h('p', { className: 'queue__status text-sub' }, label)),
    );
    if (state === 'waiting' || state === 'running')
      item.row.append(
        button({
          label: `取消匯入 ${name}`,
          icon: 'close',
          iconOnly: true,
          onClick: () => {
            item.controller.abort();
            if (item.state === 'waiting') show(item, 'cancelled');
          },
        }),
      );
    // 按鈕被換掉時保留鍵盤位置
    if (hadFocus) (item.row.querySelector('button') ?? item.row).focus();
    if (state !== 'waiting' && state !== 'running') announcer.textContent = `${name} ${label}`;
    showHeading();
    return progress;
  }

  function showHeading() {
    const count = (state: Item['state']) => items.filter((i) => i.state === state).length;
    const left = count('waiting') + count('running');
    const summary = [
      ['已匯入', count('done')],
      ['失敗', count('failed')],
      ['取消', count('cancelled')],
    ] as const;
    heading.textContent = left
      ? `匯入中　${items.length - left + 1}／${items.length}`
      : summary
          .filter(([, n]) => n > 0)
          .map(([text, n]) => `${text} ${n}`)
          .join('、');
  }

  async function run() {
    running = true;
    addEventListener('beforeunload', warnBeforeLeaving);
    // 逐本處理：同時解析多本大檔會耗盡記憶體。途中加入的檔案也會輪到
    for (const item of items) {
      if (item.state !== 'waiting') continue;
      const progress = show(item, 'running');
      try {
        const book = await importBook(item.file, {
          storage: options.storage,
          parsers: options.parsers,
          signal: item.controller.signal,
          onProgress: (fraction) => progress?.setValue(fraction),
        });
        show(item, 'done');
        options.onImported(book);
      } catch (error) {
        if (item.controller.signal.aborted) show(item, 'cancelled');
        else show(item, 'failed', error instanceof Error ? error.message : String(error));
      }
    }
    removeEventListener('beforeunload', warnBeforeLeaving);
    running = false;
  }

  function add(files: File[]) {
    if (files.length === 0) return;
    if (!running) {
      items = [];
      list.replaceChildren();
    }
    for (const file of files) {
      const item: Item = {
        file,
        state: 'waiting',
        controller: new AbortController(),
        row: h('li', { tabIndex: -1 }),
      };
      items.push(item);
      list.append(item.row);
      show(item, 'waiting');
    }
    queue.hidden = false;
    if (!running) run();
  }

  const dragging = (on: boolean) => drop.classList.toggle('is-over', on);
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging(true);
  });
  addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) dragging(false); // 離開視窗
  });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging(false);
    add([...(e.dataTransfer?.files ?? [])]);
  });

  return { el: h('section', { className: 'import' }, drop, input, queue, announcer), choose };
}
