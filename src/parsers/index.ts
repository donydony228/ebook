import type { Parsers } from '../import';

export const parsers: Parsers = {
  pdf: async () => (await import('./pdf')).parsePdf,
  epub: async () => (await import('./epub')).parseEpub,
  txt: async () => (await import('./text')).parseText,
  md: async () => (await import('./markdown')).parseMarkdown,
};
