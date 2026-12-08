import { invoke } from '@tauri-apps/api/core';
import type { CaptureResult } from '@/types';

export async function readFrozenPixels({ id, width, height }: CaptureResult): Promise<ImageData> {
  const frame = await invoke<ArrayBuffer | number[]>('read_capture_frame', { screenId: id });
  const pixels =
    frame instanceof ArrayBuffer ? new Uint8ClampedArray(frame) : Uint8ClampedArray.from(frame);
  if (pixels.length !== width * height * 4) {
    throw new Error('Captured pixels do not match the display dimensions');
  }
  return new ImageData(pixels, width, height);
}
