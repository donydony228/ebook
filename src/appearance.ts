import { button, h, openSheet, segmented, slider } from './ui';

/** index.html 也會讀取，改名時須一併修改 */
const KEY = 'appearance';
const LIGHT_THEME = { light: '亮色', sepia: '護眼' };
const THEME = { auto: '跟隨系統', ...LIGHT_THEME, dark: '暗色' };
const FONT = { serif: 'var(--font-serif)', sans: 'var(--font-ui)' };
const SIZE = { min: 16, max: 30 };
const LEADING = { tight: '1.5', normal: '1.7', loose: '2' };
/** 左右翻頁或上下捲動；原頁模式一律左右翻頁 */
const FLOW = { pages: '左右翻頁', scroll: '上下捲動' };
/** 自動播放的速度，每分鐘幾行 */
export const SPEED = { min: 2, max: 60 };
const MARGIN = { narrow: '16px', normal: '28px', wide: '40px' };

export interface Appearance {
  theme: keyof typeof THEME;
  /** 跟隨系統且系統為淺色時使用 */
  lightTheme: keyof typeof LIGHT_THEME;
  font: keyof typeof FONT;
  size: number;
  leading: keyof typeof LEADING;
  margin: keyof typeof MARGIN;
  flow: keyof typeof FLOW;
  speed: number;
}

/** 內文數值與 tokens.css 的預設相同 */
const DEFAULTS: Appearance = {
  theme: 'auto',
  lightTheme: 'light',
  font: 'serif',
  size: 20,
  leading: 'normal',
  margin: 'normal',
  flow: 'pages',
  speed: 15,
};

/** 讀取這台裝置的設定；缺少或無效的項目各自退回預設 */
export function loadAppearance(): Appearance {
  let saved: Partial<Record<keyof Appearance, unknown>> = {};
  try {
    saved = Object(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    // 內容損壞，或瀏覽器不允許存取
  }
  const { theme, lightTheme, font, size, leading, margin, flow, speed } = saved;
  const known = <T extends object>(table: T, key: unknown): key is keyof T =>
    typeof key === 'string' && Object.hasOwn(table, key);
  const within = ({ min, max }: typeof SIZE, value: unknown): value is number =>
    Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
  return {
    theme: known(THEME, theme) ? theme : DEFAULTS.theme,
    lightTheme: known(LIGHT_THEME, lightTheme) ? lightTheme : DEFAULTS.lightTheme,
    font: known(FONT, font) ? font : DEFAULTS.font,
    size: within(SIZE, size) ? size : DEFAULTS.size,
    leading: known(LEADING, leading) ? leading : DEFAULTS.leading,
    margin: known(MARGIN, margin) ? margin : DEFAULTS.margin,
    flow: known(FLOW, flow) ? flow : DEFAULTS.flow,
    speed: within(SPEED, speed) ? speed : DEFAULTS.speed,
  };
}

const systemDark = () => matchMedia('(prefers-color-scheme: dark)');

/** 目前套用的設定 */
let active = DEFAULTS;
export const activeAppearance = (): Readonly<Appearance> => active;

export function applyAppearance(appearance: Appearance) {
  active = appearance;
  const { theme, lightTheme, font, size, leading, margin } = appearance;
  const { style, dataset } = document.documentElement;
  dataset.theme = theme === 'auto' ? (systemDark().matches ? 'dark' : lightTheme) : theme;
  // iPhone 狀態列的底色
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (bar) bar.content = getComputedStyle(document.documentElement).getPropertyValue('--color-bg');
  style.setProperty('--reading-font', FONT[font]);
  style.setProperty('--reading-size', `${size}px`);
  style.setProperty('--reading-leading', LEADING[leading]);
  style.setProperty('--reading-margin', MARGIN[margin]);
}

/** 套用並保存 */
export function saveAppearance(appearance: Appearance) {
  applyAppearance(appearance);
  try {
    localStorage.setItem(KEY, JSON.stringify(appearance));
  } catch {
    // 存不了時，這次開啟期間仍有效
  }
}

/** 啟動時呼叫一次：套用保存的設定，並在系統切換深淺色時更新 */
export function startAppearance() {
  applyAppearance(loadAppearance());
  systemDark().addEventListener('change', () => applyAppearance(active));
}

/** 開啟外觀面板；每次調整立即套用並保存，再觸發 onChange 讓內文重新排版。回傳關閉函式。 */
export function openAppearance(
  onChange: () => unknown,
  /** 原頁模式只能換主題，字體與排版不適用 */
  { themeOnly = false } = {},
): () => void {
  let current = loadAppearance();
  const controls = h('div', { className: 'appearance' });

  function update(change: Partial<Appearance>) {
    current = { ...current, ...change };
    saveAppearance(current);
    onChange();
  }

  function render() {
    const lightTheme = segmented({
      label: '系統為淺色時使用',
      value: current.lightTheme,
      options: (['light', 'sepia'] as const).map((theme) => ({
        value: theme,
        label: LIGHT_THEME[theme],
        theme,
      })),
      onChange: (lightTheme) => update({ lightTheme }),
    });
    lightTheme.hidden = current.theme !== 'auto';
    controls.replaceChildren(
      segmented({
        label: '主題',
        value: current.theme,
        options: (['auto', 'light', 'sepia', 'dark'] as const).map((theme) => ({
          value: theme,
          label: THEME[theme],
          ...(theme !== 'auto' && { theme }),
        })),
        onChange: (theme) => {
          update({ theme });
          lightTheme.hidden = theme !== 'auto';
        },
      }),
      lightTheme,
      segmented({
        label: '字體',
        disabled: themeOnly,
        value: current.font,
        options: [
          { value: 'serif', label: '明體' },
          { value: 'sans', label: '黑體' },
        ],
        onChange: (font) => update({ font }),
      }),
      slider({
        label: '字級',
        disabled: themeOnly,
        ...SIZE,
        value: current.size,
        format: (value) => `${value} px`,
        onInput: (size) => update({ size }),
      }).el,
      segmented({
        label: '行距',
        disabled: themeOnly,
        value: current.leading,
        options: [
          { value: 'tight', label: '緊' },
          { value: 'normal', label: '適中' },
          { value: 'loose', label: '鬆' },
        ],
        onChange: (leading) => update({ leading }),
      }),
      segmented({
        label: '邊距',
        disabled: themeOnly,
        value: current.margin,
        options: [
          { value: 'narrow', label: '窄' },
          { value: 'normal', label: '適中' },
          { value: 'wide', label: '寬' },
        ],
        onChange: (margin) => update({ margin }),
      }),
      segmented({
        label: '翻頁方式',
        disabled: themeOnly,
        value: current.flow,
        options: (['pages', 'scroll'] as const).map((flow) => ({ value: flow, label: FLOW[flow] })),
        onChange: (flow) => update({ flow }),
      }),
    );
  }
  render();

  const reset = button({
    label: '恢復預設',
    onClick: () => {
      update(DEFAULTS);
      render();
    },
  });
  return openSheet({
    title: '閱讀外觀',
    content: [
      ...(themeOnly
        ? [h('p', { className: 'text-sub' }, '原頁模式只能更換主題，字體與排版不適用。')]
        : []),
      controls,
      reset,
    ],
  });
}
