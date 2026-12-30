import type { Book } from '../shared/book';
import './book-edit.css';
import { imageCover } from './parsers/cover';
import { cover as fallbackCover } from './shelf';
import { button, h, textField, toast } from './ui';

/** 與伺服器的上限相同；超過時整筆修改會被拒絕 */
const MAX_TEXT = 500;

export interface Changes {
  title?: string;
  author?: string;
  cover?: Blob;
}

/** 編輯書名、作者與封面。點外側不關閉，避免誤觸而遺失輸入的內容 */
export function editDialog(options: {
  book: Book;
  cover?: Blob;
  /** 只包含有改動的項目 */
  onSave: (changes: Changes) => Promise<unknown>;
}) {
  const { book } = options;
  let cover: Blob | undefined;
  let url = '';

  const title = textField('書名', {
    value: book.title,
    maxLength: MAX_TEXT,
    required: true,
    autocomplete: 'off',
  });
  const author = textField('作者', {
    value: book.author,
    maxLength: MAX_TEXT,
    autocomplete: 'off',
  });
  const art = fallbackCover(book);
  function preview(blob: Blob) {
    URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    art.querySelector('img')?.remove();
    art.append(h('img', { src: url, alt: '' }));
  }
  if (options.cover) preview(options.cover);

  const error = h('p', { className: 'field__error', role: 'alert' });
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const choose = button({ label: '更換封面', onClick: () => input.click() });
  input.addEventListener('change', async () => {
    const [file] = input.files ?? [];
    input.value = ''; // 可再次選擇同一個檔案
    if (!file) return;
    error.textContent = '';
    choose.ariaBusy = 'true';
    const next = await imageCover(file).catch(() => undefined);
    choose.ariaBusy = null;
    if (next) {
      cover = next;
      preview(next);
    } else error.textContent = '無法讀取這個檔案。請選擇其他圖片。';
  });

  const save = button({
    label: '儲存',
    variant: 'primary',
    async onClick() {
      const next = { title: title.control.value.trim(), author: author.control.value.trim() };
      title.setError(next.title ? '' : '請輸入書名。');
      if (!next.title) return title.control.focus();
      const changes: Changes = {
        ...(next.title !== book.title && { title: next.title }),
        ...(next.author !== book.author && { author: next.author }),
        ...(cover && { cover }),
      };
      try {
        if (Object.keys(changes).length) await options.onSave(changes);
        dialog.close();
      } catch {
        toast('無法保存。請確認裝置還有儲存空間。');
      }
    },
  });
  save.type = 'submit'; // 按 Enter 時由瀏覽器觸發
  const dialog: HTMLDialogElement = h(
    'dialog',
    { className: 'dialog', attrs: { 'aria-labelledby': 'edit-title' } },
    h('h2', { id: 'edit-title' }, '編輯書籍資訊'),
    h(
      'form',
      {
        noValidate: true,
        onsubmit: (e: SubmitEvent) => e.preventDefault(),
      },
      h('div', { className: 'edit__cover' }, art, h('div', {}, choose, input, error)),
      title.el,
      author.el,
      h(
        'div',
        { className: 'dialog__actions' },
        button({ label: '取消', onClick: () => dialog.close() }),
        save,
      ),
    ),
  );
  dialog.addEventListener('close', () => {
    dialog.remove();
    URL.revokeObjectURL(url);
  });
  document.body.append(dialog);
  dialog.showModal();
}
