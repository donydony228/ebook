import { describe, expect, test } from 'vitest';
import css from './tokens.css?raw';

type Vars = Record<string, string>;
const vars = (body: string): Vars =>
  Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));

const palette = vars(css);
const themes: Record<string, Vars> = Object.fromEntries(
  [...css.matchAll(/\[data-theme=["'](\w+)["']\] \{([^}]*)\}/g)].map((m) => [
    m[1],
    vars(m[2] ?? ''),
  ]),
);

function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(theme: Vars, a: string, b: string) {
  const [x = 0, y = 0] = [a, b]
    .map((name) => {
      const hex = palette[theme[`--color-${name}`]?.match(/var\((.+)\)/)?.[1] ?? ''];
      if (!/^#[0-9a-f]{6}$/.test(hex ?? '')) throw new Error(`無法解析 ${name}`);
      return luminance(hex as string);
    })
    .sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

const backgrounds = ['bg', 'surface', 'muted'];
const readable = [
  ...['text', 'text-sub', 'accent', 'danger', 'warning'].flatMap((t) =>
    backgrounds.map((b) => [t, b] as const),
  ),
  ['on-accent', 'accent'],
  ['on-accent', 'accent-hover'],
  ['on-accent', 'accent-active'],
  ['on-danger', 'danger'],
] as const;
const visible = ['border', 'focus'].flatMap((t) => backgrounds.map((b) => [t, b] as const));

test('三種主題定義相同的語意色', () => {
  expect(Object.keys(themes)).toEqual(['light', 'sepia', 'dark']);
  const names = Object.keys(themes.light ?? {});
  expect(names.length).toBeGreaterThan(0);
  for (const theme of Object.values(themes)) expect(Object.keys(theme)).toEqual(names);
});

describe.each(Object.entries(themes))('%s 主題對比', (_name, theme) => {
  test.each(readable)('文字 %s／%s 達 4.5', (a, b) => {
    expect(contrast(theme, a, b)).toBeGreaterThanOrEqual(4.5);
  });
  test.each(visible)('控制項 %s／%s 達 3', (a, b) => {
    expect(contrast(theme, a, b)).toBeGreaterThanOrEqual(3);
  });
});
