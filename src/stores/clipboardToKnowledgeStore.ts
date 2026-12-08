import { create } from 'zustand';

/**
 * ClipboardToKnowledgeStore - 用于 Clipboard 和 Knowledge 路由之间的通信
 *
 * 当用户从剪贴板页面点击"保存到知识库"时，设置 pendingContent，
 * 然后导航到 Knowledge 页面处理该内容。
 */

interface ClipboardToKnowledgeState {
  pendingContent: string | null;
  setPendingContent: (content: string | null) => void;
  consumePendingContent: () => string | null;
}

export const useClipboardToKnowledgeStore = create<ClipboardToKnowledgeState>((set, get) => ({
  pendingContent: null,
  setPendingContent: (content) => set({ pendingContent: content }),
  consumePendingContent: () => {
    const content = get().pendingContent;
    if (content) {
      set({ pendingContent: null });
    }
    return content;
  },
}));