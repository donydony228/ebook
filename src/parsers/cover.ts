const MAX = { width: 480, height: 960 };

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
