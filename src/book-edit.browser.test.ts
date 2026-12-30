import './styles/tokens.css';
import './styles/base.css';
import { afterEach, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { Book } from '../shared/book';
import { editDialog } from './book-edit';

const book = { id: 'a', title: '舊書名', author: '舊作者' } as Book;
const onSave = vi.fn(async () => {});
const open = (cover?: Blob) => editDialog({ book, onSave, ...(cover && { cover }) });
afterEach(() => {
  onSave.mockReset();
  document.body.replaceChildren();
});

const dialog = () => document.querySelector<HTMLDialogElement>('dialog');
const field = (n: number) => dialog()?.querySelectorAll<HTMLInputElement>('.field input')[n];
const click = (label: string) =>
  [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)?.click();
const errors = () =>
  [...(dialog()?.querySelectorAll('.field__error') ?? [])].map((e) => e.textContent).join('');
const picked = () => dialog()?.querySelector<HTMLImageElement>('.cover img');
async function choose(file: File) {
  const input = dialog()?.querySelector<HTMLInputElement>('input[type=file]');
  if (!input) throw new Error();
  const data = new DataTransfer();
  data.items.add(file);
  input.files = data.files;
  input.dispatchEvent(new Event('change'));
}
async function image(width: number, height: number, type = 'image/png') {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')?.fillRect(0, 0, 1, 1);
  return new File([await canvas.convertToBlob({ type })], 'a', { type });
}

test('只送出有改動的項目，並去掉前後空白', async () => {
  open();
  expect(field(0)?.value).toBe('舊書名');
  await userEvent.fill(field(0) as HTMLInputElement, '  新書名 ');
  await userEvent.keyboard('{Enter}');
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ title: '新書名' });

  open();
  await userEvent.fill(field(1) as HTMLInputElement, '');
  click('儲存');
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(onSave).toHaveBeenLastCalledWith({ author: '' });

  open();
  click('儲存');
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(onSave).toHaveBeenCalledTimes(2); // 沒有改動就不送出
});

test('書名空白時不能儲存，字數有上限', async () => {
  open();
  await userEvent.fill(field(0) as HTMLInputElement, ' 　 ');
  click('儲存');
  expect(errors()).toBe('請輸入書名。');
  expect(document.activeElement).toBe(field(0));
  expect(onSave).not.toHaveBeenCalled();
  expect([field(0)?.maxLength, field(1)?.maxLength]).toEqual([500, 500]);
});

test('封面縮小並重新編碼為 JPEG，不放大小圖', async () => {
  const sizeOf = async () => {
    const [[changes]] = onSave.mock.calls as unknown as [[{ cover: Blob }]];
    expect(changes.cover.type).toBe('image/jpeg');
    const { width, height } = await createImageBitmap(changes.cover);
    onSave.mockClear();
    return [width, height];
  };
  for (const [file, expected] of [
    [await image(1200, 1800), [480, 720]],
    [await image(100, 150, 'image/webp'), [100, 150]],
  ] as const) {
    open();
    await choose(file);
    await vi.waitFor(() => expect(picked()?.naturalWidth).toBeGreaterThan(0));
    click('儲存');
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(await sizeOf()).toEqual(expected);
  }
});

test('不是圖片的檔案會被拒絕，保留原封面', async () => {
  open(await image(20, 30));
  const before = picked()?.src;
  expect(before).toBeTruthy();
  for (const file of [
    new File(['文字'], 'a.png', { type: 'image/png' }),
    new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' }),
  ]) {
    await choose(file);
    await vi.waitFor(() => expect(errors()).toBe('無法讀取這個檔案。請選擇其他圖片。'));
    expect(picked()?.src).toBe(before);
  }
  click('儲存');
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(onSave).not.toHaveBeenCalled();
});

test('取消不儲存；保存失敗時留在畫面上，輸入的內容還在', async () => {
  open();
  await userEvent.fill(field(0) as HTMLInputElement, '新');
  click('取消');
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(onSave).not.toHaveBeenCalled();

  open();
  onSave.mockRejectedValueOnce(new Error());
  await userEvent.fill(field(0) as HTMLInputElement, '新');
  click('儲存');
  await vi.waitFor(() =>
    expect(document.querySelector('.toast')?.textContent).toContain('無法保存'),
  );
  expect(field(0)?.value).toBe('新');
});
