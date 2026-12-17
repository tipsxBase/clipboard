import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  clipboardImageFiles,
  describeEditorImage,
  saveEditorImage,
  type EditorImage,
} from './editorImageFiles';

type Destination = {
  isCurrent: () => boolean;
  insert: (images: EditorImage[]) => boolean;
};

export function useClipboardImagePaste(onNotice?: (notice?: string) => void) {
  const { t } = useTranslation();
  const pending = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const handleImagePaste = (event: ClipboardEvent, getDestination: () => Destination | null) => {
    const files = clipboardImageFiles(event.clipboardData);
    if (!files.length) return false;
    event.preventDefault();
    if (pending.current) return true;

    const destination = getDestination();
    if (!destination) {
      onNotice?.(t('knowledge.editorImagePastePosition'));
      return true;
    }
    const descriptions = files.map(describeEditorImage);
    if (descriptions.some((description) => !description)) {
      onNotice?.(t('knowledge.editorImagePasteFormat'));
      return true;
    }

    pending.current = true;
    onNotice?.(t('knowledge.editorImagePasteSaving'));
    const isCurrent = () => mounted.current && destination.isCurrent();
    const upload = async () => {
      let notice: string | undefined;
      try {
        // Keep peak IPC memory bounded when the clipboard contains multiple image files.
        const images: EditorImage[] = [];
        for (const [index, description] of descriptions.entries()) {
          if (!description || !isCurrent()) break;
          const src = await saveEditorImage(files[index], description.extension, isCurrent);
          if (!src) break;
          images.push({ src, alt: description.alt });
        }
        if (images.length !== files.length || !isCurrent()) {
          notice = t('knowledge.editorImagePastePositionChanged');
        } else if (!destination.insert(images)) {
          notice = t('knowledge.editorImagePastePosition');
        }
      } catch (error) {
        console.error('Unable to paste an image into the knowledge editor', error);
        notice = t('knowledge.editorImagePasteFailed');
      } finally {
        pending.current = false;
        if (mounted.current) onNotice?.(notice);
      }
    };
    void upload();
    return true;
  };

  return { handleImagePaste, pending };
}
