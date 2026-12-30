import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { type Filter, shelfFilter } from './shelf-filter';

const seen: Filter[] = [];
const create = () => {
  const view = shelfFilter((filter) => seen.push({ ...filter }));
  document.body.append(view.toggle, view.el);
  return view;
};
beforeEach(async () => {
  await page.viewport(1200, 800);
  localStorage.clear();
  seen.length = 0;
});
afterEach(() => document.body.replaceChildren());
const search = () => document.querySelector('input[type=search]') as HTMLInputElement;
const sort = () => document.querySelector('select') as HTMLSelectElement;

test('輸入時立即搜尋，注音選字完成後才搜尋', async () => {
  create();
  await userEvent.type(search(), 'ab');
  expect(seen.map((f) => f.query)).toEqual(['a', 'ab']);
  search().value = 'ㄏㄨ';
  search().dispatchEvent(new InputEvent('input', { isComposing: true }));
  expect(seen).toHaveLength(2);
  search().value = '紅';
  search().dispatchEvent(new CompositionEvent('compositionend'));
  expect(seen.at(-1)?.query).toBe('紅');
});

test('記住排序，但不記住搜尋；存的值無效或存不了時仍可使用', async () => {
  create();
  await userEvent.selectOptions(sort(), '書名');
  await userEvent.type(search(), 'a');
  expect(seen.at(-1)).toEqual({ query: 'a', status: 'all', sort: 'title' });
  document.body.replaceChildren();
  expect(create().filter).toEqual({ query: '', status: 'all', sort: 'title' });
  expect(sort().value).toBe('title');

  document.body.replaceChildren();
  localStorage.setItem('sort', 'constructor');
  expect(create().filter.sort).toBe('recent');
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error();
  });
  await userEvent.selectOptions(sort(), '加入時間');
  expect(seen.at(-1)?.sort).toBe('added');
  set.mockRestore();
});

test('一鍵清除搜尋與狀態，排序不變', async () => {
  const view = create();
  await userEvent.selectOptions(sort(), '書名');
  await userEvent.type(search(), 'a');
  await userEvent.click(page.getByRole('radio', { name: '讀完' }));
  expect(seen.at(-1)).toEqual({ query: 'a', status: 'finished', sort: 'title' });
  view.clear();
  expect(seen.at(-1)).toEqual({ query: '', status: 'all', sort: 'title' });
  expect(search().value).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[value=all]')?.checked).toBe(true);
  expect(document.activeElement).toBe(search());
});

test('手機由按鈕展開，收起時清除條件', async () => {
  const { toggle, el } = create();
  expect(toggle.checkVisibility()).toBe(false);
  expect(el.checkVisibility()).toBe(true);
  await page.viewport(390, 844);
  expect(el.checkVisibility()).toBe(false);
  toggle.click();
  expect(el.checkVisibility()).toBe(true);
  expect(toggle.ariaExpanded).toBe('true');
  expect(document.activeElement).toBe(search());
  await userEvent.type(search(), 'a');
  toggle.click();
  expect(el.checkVisibility()).toBe(false);
  expect(toggle.ariaExpanded).toBe('false');
  expect(seen.at(-1)?.query).toBe('');
});
