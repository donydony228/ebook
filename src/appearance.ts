import { button, h, openSheet, segmented, slider } from './ui';

const KEY = 'appearance';
const SIZE = { min: 16, max: 30 };
const LEADING = { tight: '1.5', normal: '1.7', loose: '2' };
const MARGIN = { narrow: '16px', normal: '28px', wide: '40px' };

export interface Appearance {
  size: number;
  leading: keyof typeof LEADING;
  margin: keyof typeof MARGIN;
}

/** 與 tokens.css 的內文預設相同 */
const DEFAULTS: Appearance = { size: 20, leading: 'normal', margin: 'normal' };

/** 讀取這台裝置的設定；缺少或無效的項目各自退回預設 */
export function loadAppearance(): Appearance {
  let saved: Partial<Record<keyof Appearance, unknown>> = {};
  try {
    saved = Object(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    // 內容損壞，或瀏覽器不允許存取
  }
  const { size, leading, margin } = saved;
  const known = <T extends object>(table: T, key: unknown): key is keyof T =>
    typeof key === 'string' && Object.hasOwn(table, key);
  return {
    size:
      Number.isInteger(size) && Number(size) >= SIZE.min && Number(size) <= SIZE.max
        ? Number(size)
        : DEFAULTS.size,
    leading: known(LEADING, leading) ? leading : DEFAULTS.leading,
    margin: known(MARGIN, margin) ? margin : DEFAULTS.margin,
  };
}

export function applyAppearance({ size, leading, margin }: Appearance) {
  const { style } = document.documentElement;
  style.setProperty('--reading-size', `${size}px`);
  style.setProperty('--reading-leading', LEADING[leading]);
  style.setProperty('--reading-margin', MARGIN[margin]);
}

/** 開啟外觀面板；每次調整立即套用並保存，再觸發 onChange 讓內文重新排版。回傳關閉函式。 */
export function openAppearance(onChange: () => void): () => void {
  let current = loadAppearance();
  const controls = h('div', { className: 'sheet__body' });

  function update(change: Partial<Appearance>) {
    current = { ...current, ...change };
    applyAppearance(current);
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      // 存不了時，這次開啟期間仍有效
    }
    onChange();
  }

  function render() {
    controls.replaceChildren(
      slider({
        label: '字級',
        ...SIZE,
        value: current.size,
        format: (value) => `${value} px`,
        onInput: (size) => update({ size }),
      }).el,
      segmented({
        label: '行距',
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
        value: current.margin,
        options: [
          { value: 'narrow', label: '窄' },
          { value: 'normal', label: '適中' },
          { value: 'wide', label: '寬' },
        ],
        onChange: (margin) => update({ margin }),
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
  return openSheet({ title: '閱讀外觀', content: [controls, reset] });
}
