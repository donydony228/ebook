import type { Book } from '../shared/book';
import './shelf.css';
import type { createStorage } from './storage';
import { button as createButton, emptyState, h, icon, progressBar } from './ui';

export type Entry = Awaited<ReturnType<ReturnType<typeof createStorage>['listBooks']>>[number];

/** 沒有封面時的配色數；色彩在 shelf.css */
const COLORS = 6;

/** 最近讀過或剛加入的在前 */
const recent = ({ book, progress }: Entry) => Math.max(progress?.readAt ?? 0, book.addedAt);
/** 讀完才顯示 100% */
const percent = (fraction: number) => (fraction >= 1 ? 1 : Math.floor(fraction * 100) / 100);

function cover({ id, title }: Book) {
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
  /** 書庫沒有書時顯示 */
  empty: () => HTMLElement;
}) {
  interface Tile {
    entry: Entry;
    el: HTMLLIElement;
    button: HTMLButtonElement;
    status: HTMLElement;
    update: () => void;
  }
  const tiles = new Map<string, Tile>();
  /** 已載入的封面；updatedAt 不同時重新讀取 */
  const covers = new Map<string, { updatedAt: number; url?: string }>();
  const downloads = new Map<string, number>();
  let current: Entry | undefined;
  let heroBar: ReturnType<typeof progressBar> | undefined;

  const list = h('ul', { className: 'shelf__grid', attrs: { role: 'list' } });
  const hero = h('button', { type: 'button', className: 'card shelf__hero' });
  hero.addEventListener('click', () => current && options.onOpen(current));
  const heroSection = h('section', { className: 'shelf__current' }, h('h2', {}, '繼續閱讀'), hero);
  const heading = h('h2', { className: 'shelf__heading' }, '所有書籍');
  const books = h('div', {}, heroSection, heading, list);
  const el = h('div', { className: 'shelf' }, skeleton());

  function status({ book, progress, downloaded }: Entry): (Node | string)[] {
    const loading = downloads.get(book.id);
    if (loading !== undefined) return [`下載中 ${Math.floor(loading * 100)}%`];
    if (!downloaded) return [icon('cloud'), '未下載'];
    if (!progress) return ['未讀'];
    return [progress.fraction >= 1 ? '讀完' : `${Math.round(percent(progress.fraction) * 100)}%`];
  }

  function paint(target: Element, id: string) {
    const url = covers.get(id)?.url;
    if (url) target.append(h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }));
  }

  function createTile(entry: Entry): Tile {
    const button = h('button', { type: 'button', className: 'tile' });
    const label = h('span', { className: 'tile__status text-sub' });
    const tile: Tile = {
      entry,
      button,
      status: label,
      el: h('li', {}, button),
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
      },
    };
    button.addEventListener('click', () => options.onOpen(tile.entry));
    return tile;
  }

  function showHero() {
    heroSection.hidden = !current;
    if (!current) return;
    const { book, progress } = current;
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

  return {
    el,

    /** 只更新有變動的書，保留捲動位置與鍵盤焦點 */
    show(entries: Entry[]) {
      const sorted = entries.toSorted((a, b) => recent(b) - recent(a));
      const ids = new Set(sorted.map((e) => e.book.id));
      for (const [id, tile] of tiles) {
        if (ids.has(id)) continue;
        tile.el.remove();
        tiles.delete(id);
        const url = covers.get(id)?.url;
        if (url) URL.revokeObjectURL(url);
        covers.delete(id);
      }
      current = sorted
        .filter((e) => e.progress && e.progress.fraction < 1)
        .toSorted((a, b) => (b.progress?.readAt ?? 0) - (a.progress?.readAt ?? 0))[0];

      let next = list.firstChild;
      for (const entry of sorted) {
        const { id, updatedAt } = entry.book;
        let tile = tiles.get(id);
        const changed = !tile || JSON.stringify(tile.entry) !== JSON.stringify(entry);
        tile ??= createTile(entry);
        tile.entry = entry;
        tiles.set(id, tile);
        if (changed) tile.update();
        tile.el.classList.toggle('is-current', id === current?.book.id);
        if (tile.el === next) next = next.nextSibling;
        else list.insertBefore(tile.el, next); // 移動節點會失去焦點，順序沒變就不動
        if (covers.get(id)?.updatedAt !== updatedAt) loadCover(id, updatedAt);
      }
      showHero();
      heading.hidden = sorted.length === 1 && !!current; // 手機上唯一的書已在「繼續閱讀」
      const shown = sorted.length ? books : options.empty();
      if (el.firstChild !== shown) el.replaceChildren(shown);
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
