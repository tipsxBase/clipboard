import { convertFileSrc, invoke } from '@tauri-apps/api/core';

const extensionsByType = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/bmp', 'bmp'],
]);
const imageExtension = /\.(png|jpe?g|gif|webp|bmp)$/i;
const maxImageBytes = 10 * 1024 * 1024;

export const editorImageTypes = [...extensionsByType.keys()].join(',');

export type EditorImage = { src: string; alt: string };

export function describeEditorImage(file: File) {
  const extension = file.type
    ? extensionsByType.get(file.type)
    : imageExtension.exec(file.name)?.[1].toLowerCase();
  if (!extension || file.size === 0 || file.size > maxImageBytes) return null;
  return { extension, alt: file.name.replace(imageExtension, '').replace(/\s+/g, ' ').trim() };
}

export function clipboardImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  const candidates = files.length
    ? files
    : Array.from(data.items ?? []).flatMap((item) => {
        const file = item.kind === 'file' ? item.getAsFile() : null;
        return file ? [file] : [];
      });
  const images = candidates.filter((file) =>
    file.type ? file.type.startsWith('image/') : imageExtension.test(file.name)
  );
  if (!images.length) return images;

  const html = data.getData('text/html');
  if (html) {
    // A copied rich selection can also carry an image representation. Leave its text and layout intact.
    const template = document.createElement('template');
    template.innerHTML = html;
    if (template.content.textContent?.trim()) return [];
  }
  return images;
}

export async function saveEditorImage(
  file: File,
  extension: string,
  isCurrent: () => boolean
): Promise<string | null> {
  const data = Array.from(new Uint8Array(await file.arrayBuffer()));
  if (!isCurrent()) return null;
  const path = await invoke<string>('upload_editor_image', { data, extension });
  return convertFileSrc(path);
}
