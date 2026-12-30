// 元件展示頁，只在 npm run dev 時可用，不會進入正式版本。
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import './components.css';
import {
  button,
  confirmDialog,
  emptyState,
  h,
  notice,
  openSheet,
  progressBar,
  segmented,
  selectField,
  slider,
  textField,
  toast,
} from '../src/ui';

const none = () => {};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = document.documentElement;
root.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'light';

const themePicker = () =>
  segmented({
    label: '主題',
    value: root.dataset.theme ?? 'light',
    options: [
      { value: 'light', label: '亮色', theme: 'light' },
      { value: 'sepia', label: '護眼', theme: 'sepia' },
      { value: 'dark', label: '暗色', theme: 'dark' },
    ],
    onChange: (theme) => {
      root.dataset.theme = theme;
    },
  });
const sizeSlider = (disabled = false) =>
  slider({
    label: disabled ? '字級（停用）' : '字級',
    min: 16,
    max: 30,
    value: 20,
    format: (v) => `${v} px`,
    disabled,
  });

const section = (title: string, ...items: Node[]) =>
  h('section', {}, h('h2', {}, title), h('div', { className: 'demo' }, ...items));
const row = (...items: Node[]) => h('div', { className: 'demo-row' }, ...items);

const busy = button({ label: '載入中', variant: 'primary', onClick: none });
busy.ariaBusy = 'true';
const invalid = textField('書名', { value: '' });
invalid.setError('請輸入書名');
const formats = [
  { value: 'recent', label: '最近閱讀' },
  { value: 'title', label: '書名' },
];

document.querySelector('#app')?.append(
  h('h1', {}, '元件庫'),
  h('div', { className: 'demo-theme' }, themePicker()),
  h(
    'div',
    { className: 'demo-grid' },
    section(
      '按鈕',
      row(
        button({ label: '匯入書籍', variant: 'primary', icon: 'plus', onClick: () => wait(1500) }),
        button({ label: '取消', onClick: none }),
        button({ label: '刪除', variant: 'danger', onClick: none }),
      ),
      row(busy, button({ label: '停用', variant: 'primary', disabled: true, onClick: none })),
      row(
        button({ label: '搜尋', icon: 'search', iconOnly: true, onClick: none }),
        button({ label: '目錄', icon: 'list', iconOnly: true, onClick: none }),
        button({
          label: '更多（停用）',
          icon: 'more',
          iconOnly: true,
          disabled: true,
          onClick: none,
        }),
      ),
    ),
    section(
      '輸入框與選單',
      textField('搜尋', { type: 'search', placeholder: '書名或作者' }).el,
      invalid.el,
      textField('停用', { value: '無法修改', disabled: true }).el,
      selectField('排序', formats).el,
    ),
    section(
      '滑桿與選項',
      sizeSlider().el,
      sizeSlider(true).el,
      segmented({
        label: '字體',
        value: 'ming',
        options: [
          { value: 'hei', label: '黑體' },
          { value: 'ming', label: '明體' },
        ],
        onChange: none,
      }),
      segmented({
        label: '行距（停用）',
        value: 'mid',
        disabled: true,
        options: [
          { value: 'tight', label: '緊' },
          { value: 'mid', label: '適中' },
          { value: 'loose', label: '鬆' },
        ],
        onChange: none,
      }),
    ),
    section(
      '卡片與進度',
      h(
        'button',
        { type: 'button', className: 'card' },
        h('strong', {}, '紅樓夢'),
        h('p', { className: 'text-sub' }, '可點擊的卡片'),
        progressBar('第一回', 0.42).el,
      ),
      h('div', { className: 'card' }, progressBar('正在匯入 西遊記.epub').el),
      h(
        'div',
        { ariaBusy: 'true', ariaLabel: '載入中' },
        h('div', { className: 'skeleton skeleton-demo' }),
      ),
    ),
    section(
      '彈出元件（請點擊）',
      row(
        button({
          label: '確認刪除',
          onClick: async () => {
            const ok = await confirmDialog({
              title: '刪除《紅樓夢》？',
              body: '這本書會從雲端與所有裝置永久移除，無法復原。',
              confirmLabel: '永久刪除',
              danger: true,
            });
            toast(ok ? '已刪除' : '已取消');
          },
        }),
        button({
          label: '外觀面板',
          onClick: () => {
            openSheet({ title: '閱讀外觀', content: [themePicker(), sizeSlider().el] });
          },
        }),
        button({
          label: '提示訊息',
          onClick: () => toast('同步失敗', { label: '重試', onClick: () => toast('已同步') }),
        }),
      ),
    ),
    section(
      '說明卡片',
      notice({
        title: '有新版本',
        body: '更新只需要幾秒，書籍和閱讀位置都會保留。',
        action: button({ label: '更新', variant: 'primary', onClick: none }),
      }),
    ),
    section(
      '空狀態與錯誤',
      emptyState({
        icon: 'book',
        title: '還沒有書',
        body: '在電腦匯入書籍後，會自動出現在這裡。',
        action: button({ label: '匯入書籍', variant: 'primary', onClick: none }),
      }),
      emptyState({
        icon: 'warning',
        title: '無法載入書庫',
        body: '請確認網路連線後再試一次。',
        action: button({ label: '重試', onClick: none }),
      }),
    ),
  ),
);
