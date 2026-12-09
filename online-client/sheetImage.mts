// online-client/sheetImage.mts
/**
 * A picture a player picks for their sheet, made small enough to send in one message: its longest side cut to 384
 * pixels and saved as WebP (JPEG where the browser cannot), smaller still until it fits. Taken in the player's window;
 * the GM's side checks again what it really is.
 */
import { IMAGE_LIMITS } from '../packages/atlas-host/src/sheets/sheets';

const LONGEST_SIDE = 384;
const QUALITIES = [0.85, 0.7, 0.5];

export interface SheetPicture {
  mime: 'image/webp' | 'image/jpeg';
  /** Base64 of the picture. */
  data: string;
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** The picture in `file` as something small to send; null when it cannot be read as an image or not made small enough. */
export async function sheetPicture(file: File): Promise<SheetPicture | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    for (let side = LONGEST_SIDE; side >= 96; side = Math.floor(side / 1.5)) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, width, height);
      for (const type of ['image/webp', 'image/jpeg'] as const) {
        for (const quality of QUALITIES) {
          const blob = await canvas.convertToBlob({ type, quality });
          // A browser that cannot save WebP saves a PNG instead: that is not what was asked for, so the next type is tried.
          if (blob.type !== type || blob.size === 0 || blob.size > IMAGE_LIMITS.bytes - 5000) continue;
          return { mime: type, data: base64(new Uint8Array(await blob.arrayBuffer())) };
        }
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}
