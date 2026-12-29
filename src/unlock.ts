import type { UnlockRequest } from '../shared/api';
import { button, h, textField } from './ui';

type Result = 'ok' | 'wrong' | 'offline' | 'failed';

const MESSAGES: Record<Exclude<Result, 'ok'>, string> = {
  wrong: '金鑰不正確。請確認已完整貼上。',
  offline: '無法連線。請檢查網路後再試一次。',
  failed: '伺服器暫時無法處理。請稍後再試。',
};

/** 金鑰只放在這次請求的內文；之後靠伺服器設定的 HttpOnly cookie，前端不保存也讀不到。 */
async function sendKey(key: string): Promise<Result> {
  try {
    const res = await fetch('/api/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key } satisfies UnlockRequest),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return 'ok';
    return res.status === 401 ? 'wrong' : 'failed';
  } catch {
    return 'offline';
  }
}

let pending: Promise<boolean> | undefined;

/** 在目前畫面上顯示解鎖對話框，關閉後回到原畫面。已開啟時共用同一個。回傳是否已解鎖。 */
export function requestUnlock(): Promise<boolean> {
  pending ??= openDialog().finally(() => {
    pending = undefined;
  });
  return pending;
}

function openDialog(): Promise<boolean> {
  return new Promise((resolve) => {
    let unlocked = false;
    // current-password 讓密碼管理器可以填入；不設 name，金鑰不會隨表單送到網址
    const key = textField('存取金鑰', { type: 'password', autocomplete: 'current-password' });
    const submit = button({
      label: '解鎖',
      variant: 'primary',
      onClick: async () => {
        key.setError('');
        const value = key.control.value.trim();
        if (!value) key.setError('請輸入存取金鑰。');
        else {
          const result = await sendKey(value);
          if (result === 'ok') {
            unlocked = true;
            dialog.close();
            return;
          }
          key.setError(MESSAGES[result]);
        }
        key.control.select();
      },
    });
    const dialog: HTMLDialogElement = h(
      'dialog',
      { className: 'dialog', attrs: { 'aria-labelledby': 'unlock-title' } },
      h('h2', { id: 'unlock-title' }, '解鎖書庫'),
      h('p', {}, '這台裝置解鎖後就不用再輸入。先不解鎖也能閱讀已下載的書，但不會同步。'),
      h(
        'form',
        {
          noValidate: true,
          onsubmit: (e: SubmitEvent) => {
            e.preventDefault();
            submit.click();
          },
        },
        key.el,
        h(
          'div',
          { className: 'dialog__actions' },
          button({ label: '稍後', onClick: () => dialog.close() }),
          submit,
        ),
      ),
    );
    dialog.addEventListener('close', () => {
      key.control.value = '';
      dialog.remove();
      resolve(unlocked);
    });
    document.body.append(dialog);
    dialog.showModal();
    key.control.focus();
  });
}
