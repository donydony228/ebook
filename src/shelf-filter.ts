import type { Book, Progress } from '../shared/book';
import './shelf-filter.css';
import { button, h, icon, segmented, selectField, textField } from './ui';

const SORTS = { recent: '最近閱讀', added: '加入時間', title: '書名' } as const;
type Sort = keyof typeof SORTS;
const STATUSES = { all: '全部', reading: '在讀', unread: '未讀', finished: '讀完' } as const;
export type Status = keyof typeof STATUSES;
export interface Filter {
  query: string;
  status: Status;
  sort: Sort;
}
interface Item {
  book: Book;
  progress?: Progress | undefined;
}

export const statusOf = ({ progress }: Item): Exclude<Status, 'all'> =>
  !progress ? 'unread' : progress.fraction >= 1 ? 'finished' : 'reading';

/** NFKC 把全形英數與空白轉成半形 */
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
const collator = new Intl.Collator('zh-Hant', { numeric: true });
const added = (a: Item, b: Item) => b.book.addedAt - a.book.addedAt;
/** 剛加入還沒讀的書也排在前面 */
const recent = ({ book, progress }: Item) => Math.max(progress?.readAt ?? 0, book.addedAt);
const COMPARE: Record<Sort, (a: Item, b: Item) => number> = {
  recent: (a, b) => recent(b) - recent(a),
  added,
  title: (a, b) => collator.compare(a.book.title, b.book.title) || added(a, b),
};

/** 以空白分開的每個詞都要出現在書名或作者 */
export function select<T extends Item>(items: T[], { query, status, sort }: Filter): T[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return items
    .filter((item) => {
      if (status !== 'all' && statusOf(item) !== status) return false;
      const text = normalize(`${item.book.title}\n${item.book.author}`);
      return words.every((word) => text.includes(word));
    })
    .sort(COMPARE[sort]);
}

export const isFiltered = ({ query, status }: Filter) => !!query.trim() || status !== 'all';

const KEY = 'sort';
function loadSort(): Sort {
  try {
    const saved = localStorage.getItem(KEY) ?? '';
    if (Object.hasOwn(SORTS, saved)) return saved as Sort;
  } catch {
    // 瀏覽器不允許存取
  }
  return 'recent';
}

/** 搜尋、狀態與排序。電腦固定顯示；手機由 toggle 展開，收起時清除條件，才不會看不出書變少的原因 */
export function shelfFilter(onChange: (filter: Filter) => void) {
  const filter: Filter = { query: '', status: 'all', sort: loadSort() };
  const change = (next: Partial<Filter>) => onChange(Object.assign(filter, next));

  const search = textField('搜尋', {
    type: 'search',
    placeholder: '搜尋書名或作者',
    autocomplete: 'off',
  });
  const type = () => change({ query: search.control.value });
  // 注音等輸入法選字完成前，內容還不是要找的字
  search.control.addEventListener('input', (e) => {
    if (!(e as InputEvent).isComposing) type();
  });
  search.control.addEventListener('compositionend', type);

  const status = segmented({
    label: '閱讀狀態',
    options: Object.entries(STATUSES).map(([value, label]) => ({ value: value as Status, label })),
    value: 'all',
    onChange: (value) => change({ status: value }),
  });
  const sort = selectField(
    '排序',
    Object.entries(SORTS).map(([value, label]) => ({ value, label })),
    { value: filter.sort },
  );
  sort.control.addEventListener('change', () => {
    const value = sort.control.value as Sort;
    try {
      localStorage.setItem(KEY, value);
    } catch {
      // 存不了時，這次開啟期間仍有效
    }
    change({ sort: value });
  });

  function clear() {
    search.control.value = '';
    const all = status.querySelector<HTMLInputElement>('input');
    if (all) all.checked = true;
    change({ query: '', status: 'all' });
  }

  const el = h('search', { className: 'filters' }, search.el, status, sort.el);
  const toggle = button({
    label: '搜尋與篩選',
    icon: 'search',
    iconOnly: true,
    onClick: () => {
      const open = el.classList.toggle('is-open');
      toggle.ariaExpanded = `${open}`;
      toggle.replaceChildren(icon(open ? 'close' : 'search'));
      if (open) search.control.focus();
      else clear();
    },
  });
  toggle.classList.add('filters__toggle');
  toggle.ariaExpanded = 'false';
  return {
    el,
    toggle,
    filter,
    /** 一鍵清除搜尋與狀態，排序不變 */
    clear() {
      clear();
      search.control.focus();
    },
  };
}
