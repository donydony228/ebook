import '../styles/tokens.css';
import '../styles/base.css';
import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  button,
  confirmDialog,
  h,
  openSheet,
  progressBar,
  segmented,
  selectField,
  slider,
  textField,
  toast,
} from './index';

const show = <T extends Element>(el: T) => {
  document.body.append(el);
  return el;
};
afterEach(() => document.body.replaceChildren());

test('文字不會被當成 HTML', () => {
  const el = show(h('p', {}, '<img src=x onerror=alert(1)>'));
  expect(el.children).toHaveLength(0);
  expect(el.textContent).toBe('<img src=x onerror=alert(1)>');
});

test('按鈕執行中不會重複觸發，結束後恢復', async () => {
  let finish = () => {};
  const onClick = vi.fn(() => new Promise<void>((r) => (finish = r)));
  const el = show(button({ label: '儲存', onClick }));
  el.click();
  el.click();
  expect(onClick).toHaveBeenCalledOnce();
  expect(el.ariaBusy).toBe('true');
  finish();
  await vi.waitFor(() => expect(el.ariaBusy).toBeNull());
});

test('輸入框錯誤可被輔助技術讀到，並可清除', async () => {
  const f = textField('書名');
  show(f.el);
  f.setError('請輸入書名');
  await expect.element(page.getByLabelText('書名')).toHaveAccessibleDescription('請輸入書名');
  expect(f.control.ariaInvalid).toBe('true');
  f.setError('');
  expect(f.control.ariaInvalid).toBeNull();
});

test('滑桿接受超出 0–100 的範圍，並可用鍵盤調整', async () => {
  const onInput = vi.fn();
  const s = slider({
    label: '頁',
    min: 200,
    max: 300,
    value: 250,
    format: (v) => `第 ${v} 頁`,
    onInput,
  });
  show(s.el);
  expect(s.input.valueAsNumber).toBe(250);
  expect(s.input.style.getPropertyValue('--progress')).toBe('50%');
  s.input.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onInput).toHaveBeenLastCalledWith(251);
  expect(s.input.getAttribute('aria-valuetext')).toBe('第 251 頁');
});

test('分段選擇可用方向鍵切換', async () => {
  const onChange = vi.fn();
  const options = [
    { value: 'a', label: '甲' },
    { value: 'b', label: '乙' },
  ] as const;
  const el = show(segmented({ label: '選項', options, value: 'a', onChange }));
  el.querySelector('input')?.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onChange).toHaveBeenCalledWith('b');
});

test('確認框預設停在取消，Esc 等於取消，焦點回到原處', async () => {
  const opener = show(button({ label: '開啟', onClick: () => {} }));
  opener.focus();
  const ask = () =>
    confirmDialog({ title: '刪除', body: '無法復原', confirmLabel: '刪除', danger: true });

  const first = ask();
  expect(document.activeElement?.textContent).toBe('取消');
  await userEvent.keyboard('{Escape}');
  expect(await first).toBe(false);
  expect(document.activeElement).toBe(opener);

  const second = ask();
  await page.getByRole('button', { name: '刪除' }).click();
  expect(await second).toBe(true);
  expect(document.querySelector('dialog')).toBeNull();
});

test('面板點內部不關閉，點外側關閉', async () => {
  const onClose = vi.fn();
  openSheet({ title: '外觀', content: [h('p', {}, '內容')], onClose });
  await page.getByText('內容').click();
  expect(onClose).not.toHaveBeenCalled();
  const dialog = document.querySelector('dialog') as HTMLDialogElement;
  await userEvent.click(dialog, { position: { x: 10, y: -40 }, force: true });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

test('提示訊息顯示在面板之上，動作執行後消失', async () => {
  openSheet({ title: '外觀', content: [] });
  const onClick = vi.fn();
  toast('同步失敗', { label: '重試', onClick });
  expect(document.querySelector('.toasts')?.matches(':popover-open')).toBe(true);
  (document.querySelector('.toast button') as HTMLButtonElement).click();
  expect(onClick).toHaveBeenCalledOnce();
  expect(document.querySelector('.toast')).toBeNull();

  toast('一般訊息');
  toast('已經是最後一頁', 'brief');
  const [normal, brief] = [...document.querySelectorAll('.toast')] as [Element, Element];
  expect(brief.getBoundingClientRect().height).toBeLessThan(32);
  expect(getComputedStyle(brief).pointerEvents).toBe('none');
  await vi.waitFor(() => expect(brief.isConnected).toBe(false), { timeout: 2000 });
  expect(normal.isConnected).toBe(true);
  normal.remove();
});

test('進度限制在 0–100，未知時不回報數值', () => {
  const p = progressBar('匯入', 1.7);
  const bar = show(p.el).querySelector('[role=progressbar]');
  expect(bar?.ariaValueNow).toBe('100');
  p.setValue(null);
  expect(bar?.ariaValueNow).toBeNull();
});

test('可點擊的元件至少 44px 高', () => {
  const options = [{ value: 'a', label: '甲' }];
  const none = () => {};
  const components: [Element, string][] = [
    [button({ label: '一', onClick: none }), 'button'],
    [button({ label: '二', icon: 'close', iconOnly: true, onClick: none }), 'button'],
    [textField('三').el, 'input'],
    [selectField('四', options).el, 'select'],
    [slider({ label: '五', min: 0, max: 1, value: 0 }).el, 'input'],
    [segmented({ label: '六', options, value: 'a', onChange: none }), 'label'],
  ];
  for (const [component, target] of components) {
    const wrapper = show(h('div', {}, component));
    const height = wrapper.querySelector(target)?.getBoundingClientRect().height;
    expect(height, wrapper.textContent ?? '').toBeGreaterThanOrEqual(44);
  }
});
