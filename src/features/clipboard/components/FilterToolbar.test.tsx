// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { expect, it, vi } from 'vitest';
import i18n from '@/i18n/react';
import { FilterToolbar } from './FilterToolbar';

it.each([
  { language: 'en', filters: 'Filters', type: 'Type' },
  { language: 'zh', filters: '筛选', type: '类型' },
])('localizes the type filter submenu in $language', async ({ language, filters, type }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const previousLanguage = i18n.language;

  try {
    await i18n.changeLanguage(language);
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <FilterToolbar
            clipboard={{
              activeFilter: 'all',
              timeRange: null,
              sortMode: null,
              setActiveFilter: vi.fn(),
              setTimeRange: vi.fn(),
              setSortMode: vi.fn(),
            }}
          />
        </I18nextProvider>
      );
    });
    const trigger = host.querySelector<HTMLButtonElement>(`button[aria-label="${filters}"]`)!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const menuLabels = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent
    );
    expect(menuLabels).toContain(type);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await i18n.changeLanguage(previousLanguage);
    vi.unstubAllGlobals();
  }
});
