import { expect, test } from 'vitest';
import type { Book, Progress } from '../shared/book';
import { type Filter, isFiltered, select, statusOf } from './shelf-filter';

const item = (
  title: string,
  author = '',
  extra: { added?: number; read?: [number, number] } = {},
) => ({
  book: { title, author, addedAt: extra.added ?? 0 } as Book,
  progress: extra.read && ({ fraction: extra.read[0], readAt: extra.read[1] } as Progress),
});
const all: Filter = { query: '', status: 'all', sort: 'recent' };
const titles = (items: ReturnType<typeof item>[], filter: Partial<Filter> = {}) =>
  select(items, { ...all, ...filter }).map((i) => i.book.title);

test('搜尋書名與作者，不分大小寫與全半形', () => {
  const books = [
    item('Ｍoby-Dick', 'Herman Melville'),
    item('紅樓夢', '曹雪芹'),
    item('1984', 'Orwell'),
  ];
  for (const query of [
    'moby',
    'ＭＯＢＹ',
    '  Dick ',
    'melville',
    'ＨＥＲＭＡＮ　moby',
    'dick herman',
  ])
    expect(titles(books, { query })).toEqual(['Ｍoby-Dick']);
  expect(titles(books, { query: '１９８４' })).toEqual(['1984']);
  expect(titles(books, { query: '雪芹' })).toEqual(['紅樓夢']);
  expect(titles(books, { query: 'moby 曹' })).toEqual([]);
  expect(titles(books, { query: '.*' })).toEqual([]);
  expect(titles(books, { query: '　 ' })).toHaveLength(3);
});

test('三種排序，不改動原本的陣列', () => {
  const books = [
    item('第10冊', '', { added: 3 }),
    item('第2冊', '', { added: 1, read: [0.5, 9] }),
    item('Banana', '', { added: 2, read: [1, 2.5] }),
    item('apple', '', { added: 4 }),
  ];
  const before = [...books];
  expect(titles(books)).toEqual(['第2冊', 'apple', '第10冊', 'Banana']);
  expect(titles(books, { sort: 'added' })).toEqual(['apple', '第10冊', 'Banana', '第2冊']);
  const byTitle = titles(books, { sort: 'title' });
  expect(byTitle.indexOf('apple')).toBeLessThan(byTitle.indexOf('Banana'));
  expect(byTitle.indexOf('第2冊')).toBeLessThan(byTitle.indexOf('第10冊'));
  expect(books).toEqual(before);
});

test('由進度判斷閱讀狀態', () => {
  expect(statusOf(item('a'))).toBe('unread');
  expect(statusOf(item('a', '', { read: [0, 1] }))).toBe('reading');
  expect(statusOf(item('a', '', { read: [0.999, 1] }))).toBe('reading');
  expect(statusOf(item('a', '', { read: [1, 1] }))).toBe('finished');
});

test('狀態可與搜尋、排序併用', () => {
  const books = [
    item('貓一', '', { added: 1 }),
    item('貓二', '', { added: 2, read: [0.5, 5] }),
    item('貓三', '', { added: 3, read: [0.1, 4] }),
    item('狗', '', { added: 4, read: [0.2, 9] }),
    item('貓四', '', { added: 5, read: [1, 9] }),
  ];
  expect(titles(books, { status: 'unread' })).toEqual(['貓一']);
  expect(titles(books, { status: 'finished' })).toEqual(['貓四']);
  expect(titles(books, { status: 'reading' })).toEqual(['狗', '貓二', '貓三']);
  expect(titles(books, { status: 'reading', query: '貓', sort: 'added' })).toEqual([
    '貓三',
    '貓二',
  ]);
  expect(isFiltered(all)).toBe(false);
  expect(isFiltered({ ...all, query: ' ' })).toBe(false);
  expect(isFiltered({ ...all, status: 'unread' })).toBe(true);
  expect(isFiltered({ ...all, sort: 'title' })).toBe(false);
});
