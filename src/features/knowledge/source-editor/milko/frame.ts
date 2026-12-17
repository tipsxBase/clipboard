// Adapted from MilkO 0.1.3 (MIT). See LICENSE.
import '@milkdown/crepe/theme/common/style.css';
import '@/clipo-colors.css';
import './style.css';
import { mountEditor } from './rich-editor';

import { DEFAULT_PREFERENCES, type Preferences } from './preferences';

interface Host {
  markdown: string;
  readonly: boolean;
  dark: boolean;
  preferences?: Preferences;
  showDialog(kind: 'options' | 'shortcuts', preferences: Preferences): void;
  pending(): void;
  change(markdown: string): void;
  recover(candidate: string, reason: string): void;
  save(): void;
}

export interface MilkSession {
  configure(next: Preferences): void;
  read(): string | null;
  theme(dark: boolean): void;
  setReadOnly(value: boolean): void;
  dispose(): void;
}
export type MilkFrame = Window & { openMilk?: (host: Host) => Promise<MilkSession> };

async function openMilk(host: Host): Promise<MilkSession> {
  const root = document.querySelector<HTMLElement>('#app')!;
  const notice = document.querySelector<HTMLElement>('#notice')!;
  const report = (message: string) => {
    notice.hidden = false;
    notice.textContent = message;
  };
  let preferences = host.preferences ?? DEFAULT_PREFERENCES;
  let composing = false;
  let disposed = false;
  let appDark = host.dark;
  const syncAppearance = () =>
    document.documentElement.classList.toggle(
      'dark',
      preferences.appearance === 'auto' ? appDark : preferences.appearance === 'dark'
    );
  syncAppearance();
  const editor = await mountEditor(root, host.markdown, {
    readOnly: host.readonly,
    preferences,
    notice: report,
    pending: host.pending,
    change: host.change,
    recover: host.recover,
  });
  for (const kind of ['options', 'shortcuts'] as const) {
    document.getElementById(kind)!.onclick = () => host.showDialog(kind, preferences);
  }
  document.getElementById('find')!.onclick = () => editor.find();
  root.addEventListener(
    'compositionstart',
    () => {
      composing = true;
    },
    true
  );
  root.addEventListener(
    'compositionend',
    () => {
      composing = false;
    },
    true
  );
  root.addEventListener(
    'click',
    (event) => {
      const link = event.target instanceof Element && event.target.closest('a[href]');
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute('href') ?? '';
      if (href.startsWith('#')) editor.navigate(href);
    },
    true
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (
        !event.defaultPrevented &&
        !event.shiftKey &&
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 's'
      ) {
        event.preventDefault();
        if (!composing && !event.isComposing && event.keyCode !== 229 && !event.repeat)
          queueMicrotask(() => {
            if (!disposed) host.save();
          });
      }
    },
    true
  );
  return {
    read: () => (disposed || composing ? null : editor.getSource()),
    configure(next) {
      preferences = next;
      syncAppearance();
      editor.configure(preferences);
    },
    theme(dark) {
      appDark = dark;
      syncAppearance();
      editor.configure(preferences);
    },
    setReadOnly(value) {
      editor.setReadOnly(value);
    },
    dispose() {
      disposed = true;
      void editor.destroy().catch(console.error);
    },
  };
}
// Include the upstream MIT notice with the shipped editor.
const license = document.createElement('link');
license.rel = 'license';
license.href = new URL('./LICENSE', import.meta.url).href;
document.head.append(license);
(window as MilkFrame).openMilk = openMilk;
