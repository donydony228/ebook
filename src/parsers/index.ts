import type { Parsers } from '../import';

export const parsers: Parsers = {
  txt: async () => (await import('./text')).parseText,
  md: async () => (await import('./markdown')).parseMarkdown,
};
