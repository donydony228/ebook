import './ui.css';
import { h, type IconName, icon } from './dom';

export { h, type IconName, icon } from './dom';

let nextId = 0;
const uid = () => `ui-${nextId++}`;

type Action = () => unknown;

/** onClick 回傳 Promise 時，完成前顯示載入中並忽略重複點擊。錯誤由呼叫端處理。 */
export function button(options: {
  label: string;
  onClick: Action;
  variant?: 'primary' | 'danger';
  icon?: IconName;
  /** 只顯示圖示；label 作為無障礙名稱 */
  iconOnly?: boolean;
  disabled?: boolean;
}): HTMLButtonElement {
  const { label, variant, iconOnly = false } = options;
  const el = h(
    'button',
    {
      type: 'button',
      className: ['btn', variant && `btn--${variant}`, iconOnly && 'btn--icon']
        .filter(Boolean)
        .join(' '),
      disabled: options.disabled ?? false,
      attrs: iconOnly ? { 'aria-label': label } : {},
    },
    options.icon && icon(options.icon),
    !iconOnly && label,
  );
  el.addEventListener('click', async () => {
    if (el.ariaBusy === 'true') return;
    const result = options.onClick();
    if (!(result instanceof Promise)) return;
    el.ariaBusy = 'true';
    try {
      await result;
    } finally {
      el.ariaBusy = null;
    }
  });
  return el;
}

function field<T extends HTMLInputElement | HTMLSelectElement>(
  label: string,
  control: T,
  wrapped: Node = control,
) {
  const id = uid();
  control.id = id;
  control.classList.add('field__control');
  control.setAttribute('aria-describedby', `${id}-error`);
  const error = h('p', { id: `${id}-error`, className: 'field__error', role: 'alert' });
  return {
    el: h(
      'div',
      { className: 'field' },
      h('label', { className: 'field__label', htmlFor: id }, label),
      wrapped,
      error,
    ),
    control,
    /** 空字串代表清除錯誤 */
    setError(message: string) {
      error.textContent = message;
      control.ariaInvalid = message ? 'true' : null;
    },
  };
}

export const textField = (
  label: string,
  props: Partial<
    Pick<
      HTMLInputElement,
      'type' | 'value' | 'placeholder' | 'disabled' | 'required' | 'autocomplete' | 'maxLength'
    >
  > = {},
) => field(label, h('input', props));

export function selectField(
  label: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  props: { value?: string; disabled?: boolean } = {},
) {
  const select = h(
    'select',
    { disabled: props.disabled ?? false },
    ...options.map((o) => h('option', { value: o.value }, o.label)),
  );
  if (props.value !== undefined) select.value = props.value;
  return field(label, select, h('div', { className: 'field__select' }, select, icon('down')));
}

export function slider(options: {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  /** 顯示與朗讀的文字 */
  format?: (value: number) => string;
  /** 拖曳過程持續觸發 */
  onInput?: (value: number) => void;
  /** 放開後觸發 */
  onChange?: (value: number) => void;
  disabled?: boolean;
}) {
  const { min, max, format = String } = options;
  const id = uid();
  const output = h('output', { attrs: { for: id } });
  const input = h('input', { type: 'range', id, disabled: options.disabled ?? false });
  // 先設範圍再設值，否則值會被預設的 0–100 截斷
  Object.assign(input, { min: `${min}`, max: `${max}`, step: `${options.step ?? 1}` });
  const show = () => {
    const value = input.valueAsNumber;
    input.style.setProperty('--progress', `${((value - min) / (max - min || 1)) * 100}%`);
    output.value = format(value);
    input.setAttribute('aria-valuetext', format(value));
  };
  const setValue = (value: number) => {
    input.valueAsNumber = value;
    show();
  };
  setValue(options.value);
  input.addEventListener('input', () => {
    show();
    options.onInput?.(input.valueAsNumber);
  });
  input.addEventListener('change', () => options.onChange?.(input.valueAsNumber));
  const head = h(
    'div',
    { className: 'slider__head' },
    h('label', { htmlFor: id }, options.label),
    output,
  );
  return { el: h('div', { className: 'slider' }, head, input), input, setValue };
}

export function segmented<T extends string>(options: {
  label: string;
  options: ReadonlyArray<{
    value: T;
    label: string;
    /** 顯示該閱讀主題的底色 */
    theme?: string;
  }>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}): HTMLFieldSetElement {
  const name = uid();
  return h(
    'fieldset',
    { className: 'segmented', disabled: options.disabled ?? false },
    h('legend', {}, options.label),
    h(
      'div',
      { className: 'segmented__options' },
      ...options.options.map((o) =>
        h(
          'label',
          {},
          h('input', {
            type: 'radio',
            name,
            value: o.value,
            defaultChecked: o.value === options.value,
            onchange: () => options.onChange(o.value),
          }),
          o.theme &&
            h('span', { className: 'segmented__swatch', attrs: { 'data-theme': o.theme } }),
          o.label,
        ),
      ),
    ),
  );
}

/** 點擊視窗外側時關閉；拖曳選字到外側放開不算 */
function closeOnBackdrop(dialog: HTMLDialogElement) {
  const outside = (e: MouseEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let started = false;
  dialog.addEventListener('pointerdown', (e) => {
    started = e.target === dialog && outside(e);
  });
  dialog.addEventListener('click', (e) => {
    if (started && e.target === dialog && outside(e)) dialog.close();
  });
}

/** 需要使用者確認的動作。Esc、點外側與取消都回傳 false。 */
export function confirmDialog(options: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const id = uid();
    let confirmed = false;
    const cancel = button({ label: '取消', onClick: () => dialog.close() });
    const dialog: HTMLDialogElement = h(
      'dialog',
      { className: 'dialog', attrs: { 'aria-labelledby': id, 'aria-describedby': `${id}-body` } },
      h('h2', { id }, options.title),
      h('p', { id: `${id}-body` }, options.body),
      h(
        'div',
        { className: 'dialog__actions' },
        cancel,
        button({
          label: options.confirmLabel,
          variant: options.danger ? 'danger' : 'primary',
          onClick: () => {
            confirmed = true;
            dialog.close();
          },
        }),
      ),
    );
    closeOnBackdrop(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(confirmed);
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus(); // 誤按 Enter 時不會執行危險動作
  });
}

/** 底部面板。回傳關閉函式。 */
export function openSheet(options: {
  title: string;
  content: Node[];
  onClose?: () => void;
}): () => void {
  const id = uid();
  const close = () => dialog.close();
  const dialog: HTMLDialogElement = h(
    'dialog',
    { className: 'sheet', attrs: { 'aria-labelledby': id } },
    h(
      'div',
      { className: 'sheet__head' },
      h('h3', { id }, options.title),
      button({ label: '關閉', icon: 'close', iconOnly: true, onClick: close }),
    ),
    h('div', { className: 'sheet__body' }, ...options.content),
  );
  closeOnBackdrop(dialog);
  dialog.addEventListener('close', () => {
    dialog.remove();
    options.onClose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

let toasts: HTMLElement | undefined;

/** 簡短提示停留的毫秒數 */
export const BRIEF = 1500;

/**
 * 短暫訊息。有動作按鈕時停留較久；游標或焦點停在上面時不消失。
 * brief 用於不必細讀的操作回饋：較小、較快消失，也不擋觸控。
 */
export function toast(
  message: string,
  action?: { label: string; onClick: Action } | 'brief',
): void {
  const brief = action === 'brief';
  toasts ??= h('div', { className: 'toasts', role: 'status', popover: 'manual' });
  if (!toasts.isConnected) document.body.append(toasts);
  // 重新開啟以移到最上層，避免被面板蓋住
  if (toasts.matches(':popover-open')) toasts.hidePopover();
  toasts.showPopover();

  const el = h(
    'div',
    { className: brief ? 'toast toast--brief' : 'toast' },
    message,
    action &&
      !brief &&
      button({
        label: action.label,
        onClick: () => {
          el.remove();
          return action.onClick();
        },
      }),
  );
  toasts.append(el);
  const expire = () => {
    if (el.matches(':hover, :focus-within')) setTimeout(expire, 1000);
    else el.remove();
  };
  setTimeout(expire, brief ? BRIEF : action ? 8000 : 4000);
}

/** value 為 0 到 1；null 代表進度未知 */
export function progressBar(label: string, value: number | null = null) {
  const id = uid();
  const percent = h('span');
  const bar = h('div', {
    className: 'progress__bar',
    role: 'progressbar',
    attrs: { 'aria-labelledby': id, 'aria-valuemin': '0', 'aria-valuemax': '100' },
  });
  const setValue = (next: number | null) => {
    const rounded = next === null ? null : Math.round(Math.min(1, Math.max(0, next)) * 100);
    bar.ariaValueNow = rounded === null ? null : `${rounded}`;
    bar.style.setProperty('--progress', `${rounded ?? 0}%`);
    percent.textContent = rounded === null ? '' : `${rounded}%`;
  };
  setValue(value);
  const head = h('div', { className: 'progress__head' }, h('span', { id }, label), percent);
  return { el: h('div', { className: 'progress' }, head, bar), setValue };
}

/** 留在畫面上直到使用者處理的說明；不需要回應的訊息用 toast */
export function notice(options: {
  title: string;
  body: string | Node;
  action?: HTMLButtonElement;
  onClose?: () => void;
}): HTMLElement {
  const close = button({
    label: `關閉：${options.title}`,
    icon: 'close',
    iconOnly: true,
    onClick: () => {
      el.remove();
      options.onClose?.();
    },
  });
  const el = h(
    'section',
    { className: 'card notice', role: 'status' },
    h('h2', {}, options.title),
    close,
    h('div', { className: 'notice__body' }, options.body),
    options.action,
  );
  return el;
}

/** 沒有內容或載入失敗時使用 */
export function emptyState(options: {
  icon: IconName;
  title: string;
  body: string;
  action?: HTMLButtonElement;
}): HTMLElement {
  return h(
    'div',
    { className: 'empty' },
    icon(options.icon),
    h('h2', {}, options.title),
    h('p', {}, options.body),
    options.action,
  );
}
