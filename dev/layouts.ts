// 版面比較頁（TASK-011），只供開發使用。畫面為示意，資料是假的。
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import {
  button,
  emptyState,
  h,
  icon,
  progressBar,
  segmented,
  selectField,
  slider,
  textField,
} from '../src/ui';
// 放在元件之後，才能覆寫元件樣式
import './layouts.css';

type State = 'normal' | 'empty' | 'loading' | 'error';
interface Sample {
  title: string;
  author: string;
  paper: string;
  ink: string;
  progress: number;
  remote?: boolean;
}

const params = new URLSearchParams(location.search);
const root = document.documentElement;
root.dataset.theme = params.get('theme') ?? 'light';
let state = (params.get('state') ?? 'normal') as State;
const none = () => {};

const BOOKS: Sample[] = [
  { title: '紅樓夢', author: '曹雪芹', paper: '#7b1e22', ink: '#f4e3c1', progress: 0.42 },
  { title: '西遊記', author: '吳承恩', paper: '#c8542b', ink: '#fff3df', progress: 0.12 },
  { title: '浮生六記', author: '沈復', paper: '#d9d2bf', ink: '#3b3a30', progress: 1 },
  {
    title: '聊齋誌異',
    author: '蒲松齡',
    paper: '#22344a',
    ink: '#e9dcc0',
    progress: 0,
    remote: true,
  },
  { title: '儒林外史', author: '吳敬梓', paper: '#5f7051', ink: '#fbf7e8', progress: 0.67 },
  { title: '老殘遊記', author: '劉鶚', paper: '#e6b94a', ink: '#3a2a10', progress: 0.08 },
  {
    title: '鏡花緣',
    author: '李汝珍',
    paper: '#a04c63',
    ink: '#fff0ee',
    progress: 0,
    remote: true,
  },
  { title: '三國演義', author: '羅貫中', paper: '#2e4b42', ink: '#e8e0c4', progress: 0.3 },
  {
    title: '水滸傳',
    author: '施耐庵',
    paper: '#4a4238',
    ink: '#ecdcbc',
    progress: 0,
    remote: true,
  },
  { title: '牡丹亭', author: '湯顯祖', paper: '#e4c9c6', ink: '#5a2430', progress: 1 },
];
const status = (b: Sample) =>
  b.progress === 1 ? '讀完' : b.progress === 0 ? '未讀' : `${Math.round(b.progress * 100)}%`;

function cover(b: Sample) {
  const el = h('div', { className: 'cover', ariaHidden: 'true' }, b.title);
  el.style.setProperty('--paper', b.paper);
  el.style.setProperty('--ink', b.ink);
  return el;
}
const meta = (b: Sample) =>
  h(
    'span',
    { className: 'text-sub meta' },
    b.remote && icon('cloud'),
    b.remote ? '未下載' : status(b),
  );
const iconBtn = (label: string, name: Parameters<typeof icon>[0]) =>
  button({ label, icon: name, iconOnly: true, onClick: none });
const filters = () =>
  segmented({
    label: '閱讀狀態',
    value: 'all',
    options: [
      { value: 'all', label: '全部' },
      { value: 'reading', label: '在讀' },
      { value: 'new', label: '未讀' },
      { value: 'done', label: '讀完' },
    ],
    onChange: none,
  });
const sort = () =>
  selectField('排序', [
    { value: 'recent', label: '最近閱讀' },
    { value: 'added', label: '加入時間' },
    { value: 'title', label: '書名' },
  ]).el;
const tile = (b: Sample) =>
  h('button', { type: 'button', className: 'tile' }, cover(b), h('b', {}, b.title), meta(b));

/** 非一般狀態時取代書籍區 */
function placeholder(desktop: boolean): HTMLElement | null {
  if (state === 'empty')
    return emptyState({
      icon: 'book',
      title: '還沒有書',
      body: desktop ? '把書檔拖到這裡，或從電腦選擇檔案。' : '在電腦匯入書籍後，會自動出現在這裡。',
      ...(desktop && { action: button({ label: '選擇檔案', variant: 'primary', onClick: none }) }),
    });
  if (state === 'error')
    return emptyState({
      icon: 'warning',
      title: '無法載入書庫',
      body: '請重新載入後再試一次。',
      action: button({ label: '重新載入', onClick: none }),
    });
  if (state === 'loading')
    return h(
      'div',
      { className: 'grid', ariaBusy: 'true', ariaLabel: '載入中' },
      ...Array.from({ length: desktop ? 10 : 9 }, () =>
        h('div', { className: 'skeleton cover-space' }),
      ),
    );
  return null;
}

// ---- 手機書庫 ----
const [current, ...others] = BOOKS as [Sample, ...Sample[]];
const phoneHead = (...actions: Node[]) =>
  h(
    'header',
    { className: 'bar' },
    h('h1', {}, '書庫'),
    h('div', { className: 'row' }, ...actions),
  );
const hero = () =>
  h(
    'button',
    { type: 'button', className: 'card hero' },
    cover(current),
    h(
      'div',
      {},
      h('b', { className: 'big' }, current.title),
      h('p', { className: 'text-sub' }, current.author),
      progressBar('第一回', current.progress).el,
    ),
  );

function phoneGrid() {
  return h(
    'div',
    { className: 'page' },
    phoneHead(iconBtn('搜尋與篩選', 'search'), iconBtn('設定', 'settings')),
    ...(placeholder(false)
      ? [placeholder(false) as Node]
      : [
          h('h3', {}, '繼續閱讀'),
          hero(),
          h('h3', {}, '所有書籍'),
          h('div', { className: 'grid' }, ...others.map(tile)),
        ]),
  );
}
function phoneList() {
  return h(
    'div',
    { className: 'page' },
    phoneHead(iconBtn('設定', 'settings')),
    h(
      'div',
      { className: 'bare' },
      textField('搜尋', { type: 'search', placeholder: '搜尋書名或作者' }).el,
    ),
    h('div', { className: 'bare' }, filters()),
    placeholder(false) ??
      h(
        'div',
        { className: 'list' },
        ...BOOKS.map((b) =>
          h(
            'button',
            { type: 'button', className: 'item' },
            cover(b),
            h(
              'span',
              {},
              h('b', {}, b.title),
              h('span', { className: 'text-sub' }, b.author),
              meta(b),
            ),
          ),
        ),
      ),
  );
}
function phoneShelf() {
  return h(
    'div',
    { className: 'page' },
    phoneHead(iconBtn('搜尋與篩選', 'search'), iconBtn('設定', 'settings')),
    ...(placeholder(false)
      ? [placeholder(false) as Node]
      : [
          h(
            'div',
            { className: 'carousel' },
            ...[BOOKS[0], BOOKS[4], BOOKS[7]].map((b) =>
              h(
                'button',
                { type: 'button', className: 'tile' },
                cover(b as Sample),
                h('b', { className: 'big' }, (b as Sample).title),
                progressBar((b as Sample).author, (b as Sample).progress).el,
              ),
            ),
          ),
          h('h3', {}, '所有書籍'),
          h('div', { className: 'grid grid--2' }, ...others.map(tile)),
        ]),
  );
}

// ---- 手機閱讀器 ----
const TEXT = [
  '此開卷第一回也。作者自云：因曾歷過一番夢幻之後，故將真事隱去，而借「通靈」之說，撰此《石頭記》一書也，故曰「甄士隱」云云。',
  '但書中所記何事何人？自又云：「今風塵碌碌，一事無成，忽念及當日所有之女子，一一細考較去，覺其行止見識皆出於我之上。何我堂堂鬚眉，誠不若彼裙釵哉？」',
  '列位看官：你道此書從何而來？說起根由，雖近荒唐，細按則深有趣味。待在下將此來歷註明，方使閱者了然不惑。',
];
const labelled = (label: string, name: Parameters<typeof icon>[0]) =>
  h('button', { type: 'button', className: 'tool' }, icon(name), label);
const seek = () =>
  slider({ label: '第一回', min: 0, max: 100, value: 42, format: (v) => `${v}%` }).el;

function reader(kind: 'float' | 'compact') {
  const bars =
    kind === 'float'
      ? [
          h(
            'div',
            { className: 'float float--top' },
            iconBtn('返回書庫', 'back'),
            h('b', {}, '紅樓夢'),
            iconBtn('更多', 'more'),
          ),
          h(
            'div',
            { className: 'float float--bottom' },
            seek(),
            h(
              'div',
              { className: 'tools' },
              labelled('目錄', 'list'),
              labelled('外觀', 'text'),
              labelled('原頁', 'page'),
            ),
          ),
        ]
      : [
          h(
            'div',
            { className: 'float float--bottom compact' },
            seek(),
            h(
              'div',
              { className: 'row spread' },
              iconBtn('返回書庫', 'back'),
              iconBtn('目錄', 'list'),
              iconBtn('外觀', 'text'),
              iconBtn('原頁模式', 'page'),
              iconBtn('更多', 'more'),
            ),
          ),
        ];
  const el: HTMLDivElement = h(
    'div',
    { className: 'reader' },
    h(
      'div',
      { className: 'reader__text' },
      h('h2', {}, '第一回'),
      ...TEXT.map((t) => h('p', {}, t)),
    ),
    h('div', { className: 'reader__foot text-sub' }, '第一回　42%'),
    h('button', {
      type: 'button',
      className: 'reader__tap',
      ariaLabel: '顯示或隱藏工具列',
      onclick: () => el.classList.toggle('is-clean'),
    }),
    ...bars,
  );
  return el;
}

// ---- 電腦書庫 ----
const queue = () =>
  h(
    'div',
    { className: 'queue' },
    h('h3', {}, '匯入中　1／3'),
    progressBar('水滸傳.epub', 0.64).el,
    h('p', { className: 'text-sub' }, '金瓶梅.pdf　等候中'),
    h('p', { className: 'text-sub fail' }, '西廂記.epub　有 DRM 保護，無法匯入'),
  );
const importBtn = () =>
  button({ label: '匯入書籍', variant: 'primary', icon: 'plus', onClick: none });
const deskGrid = () => placeholder(true) ?? h('div', { className: 'grid' }, ...BOOKS.map(tile));
const syncNote = () =>
  h('p', { className: 'text-sub' }, state === 'error' ? '離線' : '已同步　雲端 1.2／10 GB');

function deskTop() {
  return h(
    'div',
    { className: 'desk desk--top' },
    h(
      'header',
      { className: 'bar' },
      h('h1', {}, '書庫'),
      h(
        'div',
        { className: 'bare grow' },
        textField('搜尋', { type: 'search', placeholder: '搜尋書名或作者' }).el,
      ),
      iconBtn('設定', 'settings'),
      importBtn(),
    ),
    h(
      'div',
      { className: 'row spread filters' },
      h('div', { className: 'bare' }, filters()),
      h('div', { className: 'bare' }, sort()),
    ),
    deskGrid(),
    state === 'normal' && h('div', { className: 'card corner' }, queue()),
  );
}
function deskSide() {
  return h(
    'div',
    { className: 'desk desk--side' },
    h(
      'aside',
      {},
      h('h1', {}, '書庫'),
      h(
        'div',
        { className: 'bare' },
        textField('搜尋', { type: 'search', placeholder: '搜尋書名或作者' }).el,
      ),
      h('div', { className: 'vertical' }, filters()),
      sort(),
      h(
        'button',
        { type: 'button', className: 'drop' },
        icon('upload'),
        h('b', {}, '拖放書檔到這裡'),
        h('span', { className: 'text-sub' }, '或點一下選擇檔案'),
      ),
      state === 'normal' && queue(),
      h('div', { className: 'row spread side-foot' }, syncNote(), iconBtn('設定', 'settings')),
    ),
    h('div', { className: 'main' }, deskGrid()),
  );
}

// ---- 比較頁 ----
const phone = (title: string, note: string, content: Node) =>
  h(
    'figure',
    {},
    h('figcaption', {}, h('b', {}, title), h('span', { className: 'text-sub' }, note)),
    h(
      'div',
      { className: 'phone' },
      h('div', { className: 'screen' }, content),
      h('i', { className: 'island' }),
      h('i', { className: 'home' }),
    ),
  );
const desk = (title: string, note: string, content: Node) =>
  h(
    'figure',
    {},
    h('figcaption', {}, h('b', {}, title), h('span', { className: 'text-sub' }, note)),
    h('div', { className: 'window' }, content),
  );

const stage = h('div');
function render() {
  stage.replaceChildren(
    h('h2', { className: 'part' }, '一、手機書庫'),
    h(
      'div',
      { className: 'compare' },
      phone('甲　格狀書架', '繼續閱讀在最上面，下方三欄封面', phoneGrid()),
      phone('乙　清單', '一列一本，搜尋與篩選直接可見', phoneList()),
      phone('丙　大封面', '在讀的書左右滑動，下方兩欄大封面', phoneShelf()),
    ),
    h('h2', { className: 'part' }, '二、手機閱讀（點內文可收起工具列）'),
    h(
      'div',
      { className: 'compare' },
      phone('甲　上下浮動', '與風格頁相同，按鈕附文字', reader('float')),
      phone('乙　只有底部', '一條精簡工具列，少遮內文、單手好按', reader('compact')),
    ),
    h('h2', { className: 'part' }, '三、電腦書庫與匯入'),
    desk('甲　上方工具列', '書架最寬；可拖放到整個視窗，匯入進度顯示在右下角', deskTop()),
    desk('乙　左側欄', '搜尋、篩選、拖放區與匯入進度固定在左側', deskSide()),
  );
}
document.querySelector('#app')?.append(
  h(
    'div',
    { className: 'controls' },
    segmented({
      label: '主題',
      value: root.dataset.theme,
      options: [
        { value: 'light', label: '亮色', theme: 'light' },
        { value: 'sepia', label: '護眼', theme: 'sepia' },
        { value: 'dark', label: '暗色', theme: 'dark' },
      ],
      onChange: (t) => {
        root.dataset.theme = t;
      },
    }),
    segmented<State>({
      label: '書庫狀態',
      value: state,
      options: [
        { value: 'normal', label: '一般' },
        { value: 'empty', label: '沒有書' },
        { value: 'loading', label: '載入中' },
        { value: 'error', label: '錯誤' },
      ],
      onChange: (s) => {
        state = s;
        render();
      },
    }),
  ),
  stage,
);
render();
