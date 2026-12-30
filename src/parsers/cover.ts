const MAX = { width: 480, height: 960 };
/** 與 PDF 相同；避免很小的檔案展開成巨大的圖 */
const MAX_IMAGE_PIXELS = 50_000_000;

/** 放進封面範圍的縮放倍率 */
export const coverScale = (width: number, height: number) =>
  Math.min(MAX.width / width, MAX.height / height);

/** 畫出封面並存成 JPEG */
export async function drawCover(
  width: number,
  height: number,
  draw: (canvas: HTMLCanvasElement) => unknown,
): Promise<Blob | undefined> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  await draw(canvas);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.85),
  );
  canvas.width = 0; // Safari 不會立刻回收畫布記憶體
  return blob ?? undefined;
}

/** 載入圖片但不解碼，藉此確認尺寸。use 結束後釋放 */
export async function withImage<T>(blob: Blob, use: (image: HTMLImageElement) => T | Promise<T>) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    const loaded = await new Promise<boolean>((done) => {
      image.onload = () => done(true);
      image.onerror = () => done(false);
      image.src = url;
    });
    const pixels = image.naturalWidth * image.naturalHeight;
    return loaded && pixels > 0 && pixels <= MAX_IMAGE_PIXELS ? await use(image) : undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 由圖片檔重新繪製封面，原檔的位置資訊等不會保留。不是圖片時回傳 undefined */
export const imageCover = (blob: Blob): Promise<Blob | undefined> =>
  withImage(blob, (image) => {
    const { naturalWidth: width, naturalHeight: height } = image;
    const scale = Math.min(1, coverScale(width, height));
    return drawCover(width * scale, height * scale, (canvas) => {
      const context = canvas.getContext('2d');
      if (!context) return;
      context.fillStyle = '#fff'; // JPEG 沒有透明
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    });
  });
