import type { Parsers } from '../import';

export const parsers: Parsers = {
  pdf: async () => (await import('./pdf')).parsePdf,
  txt: async () => (await import('./text')).parseText,
  md: async () => (await import('./markdown')).parseMarkdown,
};
