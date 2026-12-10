export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  uri: string;
}

export const allowedChatAttachmentTypes =
  'image/png,image/jpeg,image/gif,image/webp,application/pdf';
const types = new Set(allowedChatAttachmentTypes.split(','));
const extensionTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};
const maxAttachmentBytes = 12 * 1024 * 1024;
const maxAttachmentCount = 8;

export function fitsChatAttachments(files: readonly Pick<ChatAttachment, 'uri'>[]) {
  return (
    files.length <= maxAttachmentCount &&
    files.reduce((size, file) => size + file.uri.length, 0) <= (maxAttachmentBytes * 4) / 3 + 1024
  );
}

export async function readChatAttachments(files: readonly File[]): Promise<ChatAttachment[]> {
  if (
    files.length > maxAttachmentCount ||
    files.reduce((size, file) => size + file.size, 0) > maxAttachmentBytes
  )
    throw new Error('attachmentLimit');
  return Promise.all(
    files.map((file) => {
      const mime = file.type || extensionTypes[file.name.split('.').pop()?.toLowerCase() ?? ''];
      if (!types.has(mime) || !file.size) throw new Error('attachmentUnsupported');
      return new Promise<ChatAttachment>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const value = String(reader.result);
          const data = value.slice(value.indexOf(',') + 1);
          const name = file.name.replace(/[\p{Cc}/\\]/gu, '_').slice(0, 120) || 'attachment';
          resolve({ id: crypto.randomUUID(), name, mime, uri: `data:${mime};base64,${data}` });
        };
        reader.onerror = () => reject(new Error('attachmentReadFailed'));
        reader.onabort = reader.onerror;
        reader.readAsDataURL(file);
      });
    })
  );
}

export function attachmentPayload(attachments: readonly ChatAttachment[]) {
  return attachments.map(({ name, mime, uri }) => ({ name, mime, uri }));
}

export function restoreChatAttachments(files: unknown, owner: string): ChatAttachment[] {
  if (!Array.isArray(files)) return [];
  return files.slice(0, maxAttachmentCount).flatMap((file, index) => {
    if (!file || typeof file !== 'object') return [];
    const { mime, name, data } = file as Record<string, unknown>;
    if (
      typeof mime !== 'string' ||
      !types.has(mime) ||
      typeof data !== 'string' ||
      data.length > (maxAttachmentBytes * 4) / 3 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    )
      return [];
    return [
      {
        id: `${owner}:${index}`,
        name: typeof name === 'string' ? name : 'attachment',
        mime,
        uri: `data:${mime};base64,${data}`,
      },
    ];
  });
}

type AttachmentDrafts = Record<string, ChatAttachment[]>;

function openDrafts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('clipo-chat-attachments', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadAttachmentDrafts(): Promise<AttachmentDrafts> {
  const database = await openDrafts();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction('drafts').objectStore('drafts').get('by-session');
      request.onsuccess = () => resolve(request.result ?? {});
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function storeAttachmentDrafts(drafts: AttachmentDrafts) {
  const database = await openDrafts();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('drafts', 'readwrite');
      transaction
        .objectStore('drafts')
        .put(
          Object.fromEntries(
            Object.entries(drafts).filter(([, attachments]) => attachments.length)
          ),
          'by-session'
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}
