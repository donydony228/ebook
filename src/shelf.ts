import type { Book } from '../shared/book';
import './shelf.css';
import { type Filter, isFiltered, select, statusOf } from './shelf-filter';
import type { createStorage } from './storage';
import { button as createButton, emptyState, h, icon, progressBar } from './ui';

export type Entry = Awaited<ReturnType<ReturnType<typeof createStorage>['listBooks']>>[number];

/** 沒有封面時的配色數；色彩在 shelf.css */
const COLORS = 6;

/** 讀完才顯示 100% */
const percent = (fraction: number) => (fraction >= 1 ? 1 : Math.floor(fraction * 100) / 100);

export function cover({ id, title }: Pick<Book, 'id' | 'title'>) {
  const color = [...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % COLORS;
  // 書名已列在封面下方，不重複朗讀
  return h(
    'span',
    { className: `cover cover--${color}`, ariaHidden: 'true' },
    h('span', {}, title),
  );
}

/** 書架：手機為「繼續閱讀」加三欄封面，電腦為封面牆 */
export function shelf(options: {
  storage: Pick<ReturnType<typeof createStorage>, 'getFile'>;
  onOpen: (entry: Entry) => void;
  /** 編輯等其他操作 */
  onMore: (entry: Entry) => void;
  /** 書庫沒有書時顯示 */
  empty: () => HTMLElement;
  /** 沿用同一個物件，內容改變後呼叫 refilter() */
  filter: Filter;
  onClear: () => void;
}) {
  interface Tile {
    entry: Entry;
    el: HTMLLIElement;
    button: HTMLButtonElement;
    more: HTMLButtonElement;
    status: HTMLElement;
    update: () => void;
  }
  const tiles = new Map<string, Tile>();
  /** 已載入的封面；updatedAt 不同時重新讀取 */
  const covers = new Map<string, { updatedAt: number; url?: string }>();
  const downloads = new Map<string, number>();
  let entries: Entry[] = [];
  let current: Entry | undefined;
  let heroBar: ReturnType<typeof progressBar> | undefined;

  const list = h('ul', { className: 'shelf__grid', attrs: { role: 'list' } });
  const hero = h('button', { type: 'button', className: 'card shelf__hero' });
  hero.addEventListener('click', () => current && options.onOpen(current));
  const heroMore = createButton({
    label: '',
    icon: 'more',
    iconOnly: true,
    onClick: () => current && options.onMore(current),
  });
  heroMore.classList.add('shelf__more');
  const heroSection = h(
    'section',
    { className: 'shelf__current' },
    h('h2', {}, '繼續閱讀'),
    hero,
    heroMore,
  );
  const heading = h('h2', { className: 'shelf__heading', role: 'status' });
  const none = emptyState({
    icon: 'search',
    title: '找不到符合的書',
    body: '試試其他書名、作者或閱讀狀態。',
    action: createButton({ label: '清除條件', onClick: options.onClear }),
  });
  const books = h('div', {}, heroSection, heading, list, none);
  const el = h('div', { className: 'shelf' }, skeleton());

  function status(entry: Entry): (Node | string)[] {
    const { book, progress, downloaded } = entry;
    const loading = downloads.get(book.id);
    if (loading !== undefined) return [`下載中 ${Math.floor(loading * 100)}%`];
    if (!downloaded) return [icon('cloud'), '未下載'];
    const state = statusOf(entry);
    if (state === 'unread') return ['未讀'];
    if (state === 'finished') return ['讀完'];
    return [`${Math.round(percent(progress?.fraction ?? 0) * 100)}%`];
  }

  function paint(target: Element, id: string) {
    const url = covers.get(id)?.url;
    if (url) target.append(h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }));
  }

  function createTile(entry: Entry): Tile {
    const button = h('button', { type: 'button', className: 'tile' });
    const label = h('span', { className: 'tile__status text-sub' });
    const more = createButton({
      label: '',
      icon: 'more',
      iconOnly: true,
      onClick: () => options.onMore(tile.entry),
    });
    more.classList.add('shelf__more');
    const tile: Tile = {
      entry,
      button,
      more,
      status: label,
      el: h('li', {}, button, more),
      update() {
        const { book } = tile.entry;
        const art = cover(book);
        paint(art, book.id);
        button.replaceChildren(
          art,
          h('b', { className: 'tile__title' }, book.title),
          book.author && h('span', { className: 'tile__author text-sub' }, book.author),
          label,
        );
        label.replaceChildren(...status(tile.entry));
        more.ariaLabel = `更多：${book.title}`;
      },
    };
    button.addEventListener('click', () => options.onOpen(tile.entry));
    return tile;
  }

  function showHero() {
    heroSection.hidden = !current;
    if (!current) return;
    const { book, progress, downloaded } = current;
    heroMore.ariaLabel = `更多：${book.title}`;
    const art = cover(book);
    paint(art, book.id);
    const loading = downloads.get(book.id);
    heroBar =
      loading === undefined
        ? progressBar('已讀', percent(progress?.fraction ?? 0))
        : progressBar('下載中', loading);
    hero.replaceChildren(
      art,
      h(
        'span',
        { className: 'shelf__info' },
        h('b', { className: 'tile__title' }, book.title),
        book.author && h('span', { className: 'tile__author text-sub' }, book.author),
        heroBar.el,
        !downloaded &&
          loading === undefined &&
          h('span', { className: 'tile__status text-sub' }, ...status(current)),
      ),
    );
  }

  function refresh(id: string) {
    tiles.get(id)?.update();
    if (current?.book.id === id) showHero();
  }

  /** 逐本讀取，避免一次開啟兩百個檔案 */
  let reading: Promise<void> = Promise.resolve();
  function loadCover(id: string, updatedAt: number) {
    const old = covers.get(id);
    covers.set(id, { ...old, updatedAt });
    reading = reading.then(async () => {
      const blob = await options.storage.getFile(id, 'cover').catch(() => undefined);
      if (!tiles.has(id)) return;
      const previous = covers.get(id)?.url;
      const url = blob && URL.createObjectURL(blob);
      covers.set(id, { updatedAt, ...(url && { url }) });
      if (url || previous) refresh(id);
      if (previous) URL.revokeObjectURL(previous);
    });
  }

  /** 只移動順序有變的書，保留捲動位置與鍵盤焦點 */
  function arrange() {
    const { filter } = options;
    const filtered = isFiltered(filter);
    const visible = select(entries, filter);
    // 搜尋時全部列在結果裡
    current = filtered
      ? undefined
      : entries
          .filter((e) => statusOf(e) === 'reading')
          .toSorted((a, b) => (b.progress?.readAt ?? 0) - (a.progress?.readAt ?? 0))[0];

    const ids = new Set(visible.map((e) => e.book.id));
    for (const [id, tile] of tiles) if (!ids.has(id)) tile.el.remove();
    let next = list.firstChild;
    for (const { book } of visible) {
      const tile = tiles.get(book.id);
      if (!tile) continue;
      tile.el.classList.toggle('is-current', book.id === current?.book.id);
      if (tile.el === next) next = next.nextSibling;
      else list.insertBefore(tile.el, next); // 移動節點會失去焦點，順序沒變就不動
    }
    showHero();
    heading.textContent = filtered ? `找到 ${visible.length} 本` : '所有書籍';
    heading.classList.toggle('is-result', filtered);
    heading.hidden = !filtered && visible.length === 1 && !!current; // 手機上唯一的書已在「繼續閱讀」
    none.hidden = !entries.length || visible.length > 0;
    const shown = entries.length ? books : options.empty();
    if (el.firstChild !== shown) el.replaceChildren(shown);
  }

  return {
    el,

    /** 只更新有變動的書 */
    show(next: Entry[]) {
      entries = next;
      const ids = new Set(entries.map((e) => e.book.id));
      for (const [id, tile] of tiles) {
        if (ids.has(id)) continue;
        tile.el.remove();
        tiles.delete(id);
        const url = covers.get(id)?.url;
        if (url) URL.revokeObjectURL(url);
        covers.delete(id);
      }
      for (const entry of entries) {
        const { id } = entry.book;
        let tile = tiles.get(id);
        const changed = !tile || JSON.stringify(tile.entry) !== JSON.stringify(entry);
        tile ??= createTile(entry);
        tile.entry = entry;
        tiles.set(id, tile);
        if (changed) tile.update();
      }
      arrange();
      // 先讀取看得到的封面
      for (const { book } of [...select(entries, options.filter), ...entries])
        if (covers.get(book.id)?.updatedAt !== book.updatedAt) loadCover(book.id, book.updatedAt);
    },

    /** 搜尋條件或排序已改變 */
    refilter() {
      if (el.contains(books)) arrange(); // 載入中、沒有書或錯誤時不必處理
    },

    fail() {
      el.replaceChildren(
        emptyState({
          icon: 'warning',
          title: '無法載入書庫',
          body: '請重新載入後再試一次。',
          action: createButton({ label: '重新載入', onClick: () => location.reload() }),
        }),
      );
    },

    /** fraction 為 0 到 1；undefined 代表結束 */
    setDownload(id: string, fraction: number | undefined) {
      const ongoing = downloads.has(id) && fraction !== undefined;
      if (fraction === undefined) downloads.delete(id);
      else downloads.set(id, fraction);
      const tile = tiles.get(id);
      tile?.status.replaceChildren(...status(tile.entry));
      if (current?.book.id !== id) return;
      if (ongoing) heroBar?.setValue(fraction);
      else showHero();
    },

    /** 封面檔案已更新 */
    refreshCover(id: string) {
      const tile = tiles.get(id);
      if (tile) loadCover(id, tile.entry.book.updatedAt);
    },

    /** 手機上目前這本只出現在「繼續閱讀」 */
    focus(id: string) {
      const onHero = current?.book.id === id && hero.checkVisibility();
      (onHero ? hero : tiles.get(id)?.button)?.focus();
    },
  };
}

function skeleton() {
  return h(
    'div',
    { className: 'shelf__grid', ariaBusy: 'true', ariaLabel: '載入中', role: 'status' },
    ...Array.from({ length: 9 }, () => h('div', { className: 'skeleton shelf__placeholder' })),
  );
}
