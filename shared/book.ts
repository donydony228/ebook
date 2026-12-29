// 前後端與所有格式共用的書籍模型。
// 內容只存純資料，不存 HTML：外部檔案裡的標記與腳本因此進不了畫面。

export type BookFormat = 'pdf' | 'epub' | 'txt' | 'md';

export interface Book {
  id: string;
  format: BookFormat;
  title: string;
  author: string;
  /** 掃描型 PDF 為 false，只能看原頁 */
  reflowable: boolean;
  /** 只有 PDF 才有 */
  pageCount?: number;
  /** 毫秒時間戳 */
  addedAt: number;
  /** 書籍資訊最後修改時間；閱讀進度另計 */
  updatedAt: number;
}

export interface Span {
  text: string;
  bold?: true;
  italic?: true;
}

export type Block = (
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; spans: Span[] }
  | { type: 'paragraph' | 'quote' | 'code'; spans: Span[] }
  | { type: 'listItem'; marker: string; depth: number; spans: Span[] }
  | { type: 'image'; imageId: string; alt: string }
  | { type: 'divider' }
) & {
  /** 來源 PDF 頁（從 0 起算），供重排與原頁模式互換位置 */
  page?: number;
};

export interface Chapter {
  /** 供目錄與工具列使用，沒有標題時為空字串；畫面上的標題是 blocks 裡的 heading，不要重複顯示 */
  title: string;
  blocks: Block[];
}

/**
 * 閱讀位置。重排內容以章節、區塊、字元偏移定位，不受字級與螢幕尺寸影響；
 * PDF 原頁模式以原始檔案的頁定位，因為掃描檔沒有文字區塊。全部從 0 起算。
 */
export type Position =
  { kind: 'text'; chapter: number; block: number; offset: number } | { kind: 'page'; page: number };

export interface TocEntry {
  title: string;
  /** 目錄層級，最上層為 0 */
  depth: number;
  target: Position;
}

export interface BookContent {
  chapters: Chapter[];
  toc: TocEntry[];
}

export interface Progress {
  bookId: string;
  position: Position;
  /** 0 到 1 */
  fraction: number;
  /** 毫秒時間戳；跨裝置不一致時以較新的為準 */
  readAt: number;
}
