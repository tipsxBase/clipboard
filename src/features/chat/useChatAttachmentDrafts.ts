import { useEffect, useRef, useState } from 'react';
import {
  fitsChatAttachments,
  loadAttachmentDrafts,
  readChatAttachments,
  storeAttachmentDrafts,
  type ChatAttachment,
} from './chatAttachments';

const empty: ChatAttachment[] = [];

export function useChatAttachmentDrafts(key: string) {
  const draftRef = useRef<Record<string, ChatAttachment[]>>({});
  const [drafts, setDrafts] = useState(draftRef.current);
  const [loaded, setLoaded] = useState(false);
  const [reading, setReading] = useState<Record<string, number>>({});

  useEffect(() => {
    let live = true;
    void loadAttachmentDrafts()
      .then((saved) => {
        if (!live) return;
        draftRef.current = { ...saved, ...draftRef.current };
        setDrafts(draftRef.current);
        setLoaded(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (loaded) void storeAttachmentDrafts(drafts).catch(() => {});
  }, [drafts, loaded]);

  const update = (map: (current: ChatAttachment[]) => ChatAttachment[], target = key) => {
    draftRef.current = { ...draftRef.current, [target]: map(draftRef.current[target] ?? empty) };
    setDrafts(draftRef.current);
  };

  const add = async (files: File[]) => {
    setReading((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }));
    try {
      const incoming = await readChatAttachments(files);
      const next = [...(draftRef.current[key] ?? empty), ...incoming];
      if (!fitsChatAttachments(next)) throw new Error('attachmentLimit');
      update(() => next);
    } finally {
      setReading((current) => ({ ...current, [key]: current[key] - 1 }));
    }
  };

  return { attachments: drafts[key] ?? empty, reading: Boolean(reading[key]), update, add };
}
