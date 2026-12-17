// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceRail } from '@/components/WorkspaceRail';
import { WindowChrome } from '@/components/root-layout/WindowChrome';
import type { KnowledgeItem } from '@/types';
import { useClipboardToKnowledgeStore } from '@/stores/clipboardToKnowledgeStore';
import { KnowledgePage } from '../../pages/KnowledgePage';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

const item: KnowledgeItem = {
  id: 1,
  title: '工作台测试笔记',
  summary: '',
  content: '<details open>\n<summary>小节</summary>\n\n正文\n\n</details>\n',
  knowledge_group_id: 1,
  source_kind: 'manual',
  status: 'active',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  word_count: 2,
  tags: [],
};
const second = { ...item, id: 2, title: '另一个分组的文章', knowledge_group_id: 2 };
const extra = Array.from({ length: 6 }, (_, index) => ({
  ...item,
  id: index + 10,
  title: `额外文章 ${index + 1}`,
}));
const hiddenArticle = { ...item, id: 29, title: '尚未加载的分组里的文章', knowledge_group_id: 6 };
const groups = [
  { id: 1, name: '测试分组', icon: 'folder' },
  { id: 2, name: '第二分组', icon: 'folder' },
  ...Array.from({ length: 4 }, (_, index) => ({
    id: index + 3,
    name: `分组 ${index + 3}`,
    icon: 'folder',
  })),
];

let mount: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const articles = [item, second, ...extra, hiddenArticle];
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (args && 'offset' in args && 'limit' in args) {
        const start = Number(args.offset);
        const end = start + Number(args.limit);
        if (command === 'list_knowledge_groups_page')
          return { items: groups.slice(start, end), has_more: groups.length > end };
        if (command === 'list_knowledge_entries_page' && 'groupId' in args) {
          const found = articles.filter(
            (article) => article.status === 'active' && article.knowledge_group_id === args.groupId
          );
          return { items: found.slice(start, end), has_more: found.length > end };
        }
        if (command === 'search_knowledge_sidebar' && 'query' in args) {
          const results =
            args.query === 'hidden'
              ? [hiddenArticle]
              : args.query === 'match'
                ? [second]
                : args.query === 'many'
                  ? [...extra, hiddenArticle]
                  : [];
          return {
            items: results.slice(start, end).map((entry) => ({
              entry,
              group: groups.find((group) => group.id === entry.knowledge_group_id),
            })),
            has_more: results.length > end,
          };
        }
      }
      if (command === 'list_knowledge_entries') {
        return articles.map(({ id, title, knowledge_group_id, status, tags }) => ({
          id,
          title,
          knowledge_group_id,
          status,
          tags,
        }));
      }
      if (command === 'list_knowledge_items') return [item];
      if (command === 'get_knowledge_groups') return groups;
      if (command === 'list_knowledge_tags') return [];
      if (command === 'get_knowledge_backlinks') return [];
      if (command === 'list_knowledge_trash') {
        return articles
          .filter((article) => article.status === 'archived')
          .map((article) => ({
            id: article.id,
            title: article.title,
            group_name: article.knowledge_group_id === 1 ? '测试分组' : '第二分组',
            expires_at: article.id === 1 ? Math.floor(Date.now() / 1000) + 3 * 86_400 : null,
          }));
      }
      if (command === 'clear_knowledge_trash' && args && 'ids' in args && Array.isArray(args.ids)) {
        const ids: number[] = [];
        for (let index = articles.length - 1; index >= 0; index--) {
          if (articles[index].status === 'archived' && args.ids.includes(articles[index].id)) {
            ids.push(articles[index].id);
            articles.splice(index, 1);
          }
        }
        return ids;
      }
      if (args && 'id' in args) {
        const index = articles.findIndex((article) => article.id === args.id);
        if (index >= 0 && command === 'rename_knowledge_item' && 'title' in args) {
          articles[index] = { ...articles[index], title: String(args.title) };
          return { title: articles[index].title, updated_at: articles[index].updated_at };
        }
        if (index >= 0 && command === 'set_knowledge_item_trashed' && 'trashed' in args) {
          articles[index] = { ...articles[index], status: args.trashed ? 'archived' : 'active' };
          return true;
        }
        if (index >= 0 && command === 'delete_knowledge_item') {
          articles.splice(index, 1);
          return undefined;
        }
      }
      if (command === 'create_knowledge_item' && args && 'knowledgeGroupId' in args) {
        const created = {
          ...item,
          id: 3,
          title: String(args.title),
          content: String(args.content),
          knowledge_group_id: Number(args.knowledgeGroupId),
        };
        articles.unshift(created);
        return created;
      }
      if (command === 'get_knowledge_item' && args && 'id' in args) {
        return articles.find((article) => article.id === args.id) ?? null;
      }
      throw new Error(`Unexpected Tauri command: ${command}`);
    });
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  useClipboardToKnowledgeStore.getState().setPendingContent(null);
  vi.unstubAllGlobals();
});

async function openWorkspace(path: string) {
  function Shell() {
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    return (
      <>
        <WindowChrome
          sidebarCollapsed={sidebarCollapsed}
          workspaceLabel="知识库"
          onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
        />
        <WorkspaceRail />
        <Outlet context={{ sidebarCollapsed }} />
      </>
    );
  }

  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/', element: <h1>剪贴板记录</h1> },
          { path: '/knowledge', element: <KnowledgePage /> },
          {
            path: '/knowledge/trash',
            lazy: async () => {
              const { KnowledgeTrashPage } = await import('../../pages/KnowledgeTrashPage');
              return { Component: KnowledgeTrashPage };
            },
          },
        ],
      },
    ],
    { initialEntries: [path] }
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  return router;
}

const clipboardLink = () => mount.querySelector<HTMLAnchorElement>('a[href="/"]')!;
const noteLink = () => mount.querySelector<HTMLButtonElement>(`button[title="${item.title}"]`)!;
const groupToggle = (name: string) =>
  [...mount.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
    (button) => button.textContent === name
  )!;
const sidebar = () => mount.querySelector('aside[aria-label="knowledge.tabKnowledge"]')!;
const articleBranch = (group: string) =>
  document.getElementById(groupToggle(group).getAttribute('aria-controls')!)!;
const more = (scope: ParentNode, label: string) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

it('loads five groups and five articles, then keeps appended articles when a folder is folded', async () => {
  await openWorkspace('/knowledge');
  expect(invoke).toHaveBeenCalledWith('list_knowledge_groups_page', { offset: 0, limit: 5 });
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain(
    'get_knowledge_groups'
  );
  expect(groupToggle('分组 6')).toBeUndefined();
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(5);
  expect(invoke).not.toHaveBeenCalledWith(
    'list_knowledge_entries_page',
    expect.objectContaining({ groupId: 2 })
  );
  await act(async () => more(articleBranch('测试分组'), 'knowledge.moreArticles').click());
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(7);
  await act(async () => groupToggle('测试分组').click());
  await act(async () => groupToggle('测试分组').click());
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(7);
  expect(
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'list_knowledge_entries_page')
  ).toHaveLength(2);
  await act(async () => more(sidebar(), 'knowledge.moreGroups').click());
  expect(groupToggle('分组 6')).not.toBeUndefined();
  expect(more(sidebar(), 'knowledge.moreGroups')).toBeNull();
});

it('finds articles in groups not loaded in the workspace and restores the browse state after clearing', async () => {
  await openWorkspace('/knowledge');
  await act(async () => more(articleBranch('测试分组'), 'knowledge.moreArticles').click());
  const input = sidebar().querySelector<HTMLInputElement>('input[type="search"]')!;
  const changeQuery = (query: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await changeQuery('hidden');
  await act(async () =>
    vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
        query: 'hidden',
        offset: 0,
        limit: 5,
      })
    )
  );
  expect(articleBranch('分组 6').textContent).toContain(hiddenArticle.title);
  await changeQuery(item.title);
  await act(async () =>
    vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
        query: item.title,
        offset: 0,
        limit: 5,
      })
    )
  );
  expect(noteLink()).toBeNull();
  await changeQuery('');
  expect(groupToggle('分组 6')).toBeUndefined();
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(7);
});

it('appends search pages without losing earlier results or querying browse pages', async () => {
  await openWorkspace('/knowledge');
  const input = sidebar().querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'many');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
        query: 'many',
        offset: 0,
        limit: 5,
      })
    )
  );
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(5);
  await act(async () => more(sidebar(), 'knowledge.moreSearchResults').click());
  expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
    query: 'many',
    offset: 5,
    limit: 5,
  });
  expect(articleBranch('测试分组').querySelectorAll('[data-article-id]')).toHaveLength(6);
  expect(articleBranch('分组 6').textContent).toContain(hiddenArticle.title);
  expect(invoke).not.toHaveBeenCalledWith(
    'list_knowledge_entries_page',
    expect.objectContaining({ groupId: 6 })
  );
});
const rowAction = (id: number, key: string) =>
  mount.querySelector<HTMLButtonElement>(`[data-article-id="${id}"] button[aria-label="${key}"]`)!;
const trashLink = () => mount.querySelector<HTMLAnchorElement>('a[href="/knowledge/trash"]')!;
const confirmDelete = () =>
  document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]')!;
const cancelDelete = () =>
  document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!;

it('keeps the article when row deletion is canceled and moves it only after confirming', async () => {
  await openWorkspace('/knowledge');
  await act(async () => rowAction(1, 'knowledge.moveToTrash').click());
  expect(invoke).not.toHaveBeenCalledWith('set_knowledge_item_trashed', expect.anything());
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () => cancelDelete().click());
  expect(noteLink()).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('set_knowledge_item_trashed', expect.anything());
  await act(async () => rowAction(1, 'knowledge.moveToTrash').click());
  await act(async () => confirmDelete().click());
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'set_knowledge_item_trashed')).toEqual([
    ['set_knowledge_item_trashed', { id: 1, trashed: true }],
  ]);
  expect(noteLink()).toBeNull();
});

it('warns about a dirty draft in the article deletion dialog and preserves it on cancel', async () => {
  await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const disclosure = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
  await act(async () => disclosure.click());
  const trashButton = [...mount.querySelectorAll<HTMLButtonElement>('.workspace-content button')].find(
    (button) => button.textContent?.trim() === 'knowledge.moveToTrash'
  )!;
  await act(async () => trashButton.click());
  const alert = document.querySelector('[role="alertdialog"]');
  expect(alert?.textContent ?? '').toContain('knowledge.moveDirtyToTrashConfirm');
  expect(invoke).not.toHaveBeenCalledWith('set_knowledge_item_trashed', expect.anything());
  await act(async () => cancelDelete().click());
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  expect(disclosure.isConnected).toBe(true);
});

it('opens a single trash route and restores articles to their original groups', async () => {
  const router = await openWorkspace('/knowledge');
  expect(mount.querySelectorAll('a[href="/knowledge/trash"]')).toHaveLength(1);
  expect(mount.querySelector('nav[aria-label="knowledge.groups"]')?.contains(trashLink())).toBe(
    false
  );
  await act(async () => {
    trashLink().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/knowledge/trash'));
  });
  expect(router.state.location.pathname).toBe('/knowledge/trash');
  expect(mount.textContent).toContain('knowledge.trashEmpty');
  await act(async () => {
    await router.navigate('/knowledge');
  });
  await act(async () => groupToggle('第二分组').click());
  await act(async () => rowAction(1, 'knowledge.moveToTrash').click());
  await act(async () => confirmDelete().click());
  await act(async () => rowAction(2, 'knowledge.moveToTrash').click());
  await act(async () => confirmDelete().click());
  expect(noteLink()).toBeNull();
  await act(async () => trashLink().click());
  expect(invoke).not.toHaveBeenCalledWith('get_knowledge_item', expect.anything());
  expect(mount.querySelector('[data-article-id="1"]')?.textContent).toContain('测试分组');
  expect(mount.querySelector('[data-article-id="2"]')?.textContent).toContain('第二分组');
  expect(mount.querySelector('[data-article-id="1"] time')?.textContent).toContain(
    'knowledge.trashRemainingDays'
  );
  expect(mount.querySelector('[data-article-id="2"]')?.textContent).toContain(
    'knowledge.trashNoExpiration'
  );
  expect(rowAction(1, 'knowledge.restoreArticle')).not.toBeNull();
  await act(async () => rowAction(1, 'knowledge.restoreArticle').click());
  expect(mount.querySelector('[data-article-id="1"]')).toBeNull();
  expect(mount.querySelector('[data-article-id="2"]')).not.toBeNull();
  await act(async () => {
    await router.navigate('/knowledge');
  });
  expect(rowAction(1, 'knowledge.moveToTrash')).not.toBeNull();
});

it('protects an unsaved article when navigating to the independent trash route', async () => {
  const router = await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const disclosure = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
  await act(async () => disclosure.click());
  await act(async () => trashLink().click());
  expect(router.state.location.pathname).toBe('/knowledge');
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!.click()
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
});

it('clears only the articles included in the confirmation after confirmation is accepted', async () => {
  await openWorkspace('/knowledge');
  await act(async () => rowAction(1, 'knowledge.moveToTrash').click());
  await act(async () => confirmDelete().click());
  await act(async () => trashLink().click());
  const clear = mount.querySelector<HTMLButtonElement>(
    'button[aria-label="knowledge.clearTrash"]'
  )!;
  await act(async () => clear.click());
  expect(invoke).not.toHaveBeenCalledWith('clear_knowledge_trash', expect.anything());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!.click()
  );
  expect(mount.querySelector('[data-article-id="1"]')).not.toBeNull();
  await act(async () => clear.click());
  await act(async () => confirmDelete().click());
  expect(invoke).toHaveBeenCalledWith('clear_knowledge_trash', { ids: [1] });
  expect(mount.textContent).toContain('knowledge.trashEmpty');
});

it('renames inline without discarding the open draft or writing its body', async () => {
  await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const editor = mount.querySelector('.clipo-editor');
  const disclosure = editor?.querySelector<HTMLButtonElement>('.clipo-details-toggle');
  await act(async () => disclosure?.click());
  await act(async () =>
    noteLink().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
  );
  const input = mount.querySelector<HTMLInputElement>(
    'input[aria-label="knowledge.renameArticle"]'
  )!;
  expect(input?.value).toBe(item.title);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      '新的文章标题'
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  );
  expect(invoke).toHaveBeenCalledWith('rename_knowledge_item', { id: 1, title: '新的文章标题' });
  expect(invoke).not.toHaveBeenCalledWith('update_knowledge_item', expect.anything());
  expect(mount.querySelector('button[title="新的文章标题"]')?.getAttribute('aria-current')).toBe(
    'true'
  );
  expect(mount.querySelector('.clipo-editor')).toBe(editor);
  expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
  expect(
    mount.querySelector<HTMLInputElement>('input[placeholder="knowledge.titlePlaceholder"]')?.value
  ).toBe('新的文章标题');
});

it('double-clicks a different article through an unsaved draft without switching editors', async () => {
  await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const disclosure = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
  await act(async () => disclosure.click());
  await act(async () => groupToggle('第二分组').click());
  const other = mount.querySelector<HTMLButtonElement>(`button[title="${second.title}"]`)!;
  await act(async () => {
    other.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    other.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    other.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
  });
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(
    mount.querySelector<HTMLInputElement>('input[aria-label="knowledge.renameArticle"]')?.value
  ).toBe(second.title);
  expect(invoke).not.toHaveBeenCalledWith('get_knowledge_item', { id: second.id });
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
});

it('offers right-click actions without selection and only deletes after confirmation', async () => {
  await openWorkspace('/knowledge');
  await act(async () =>
    noteLink().dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 40,
        clientY: 60,
      })
    )
  );
  const menu = document.querySelector('[role="menu"]');
  expect(menu?.textContent).toContain('knowledge.renameArticle');
  expect(menu?.textContent).not.toContain('knowledge.permanentDelete');
  const remove = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
    (action) => action.textContent?.trim() === 'knowledge.moveToTrash'
  );
  await act(async () => remove?.click());
  expect(invoke).not.toHaveBeenCalledWith('set_knowledge_item_trashed', expect.anything());
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () => confirmDelete().click());
  expect(invoke).toHaveBeenCalledWith('set_knowledge_item_trashed', { id: 1, trashed: true });
  expect(invoke).not.toHaveBeenCalledWith('delete_knowledge_item', expect.anything());
  await act(async () => trashLink().click());
  await act(async () => rowAction(1, 'knowledge.permanentDelete').click());
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('delete_knowledge_item', expect.anything());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]')!.click()
  );
  expect(invoke).toHaveBeenCalledWith('delete_knowledge_item', { id: 1 });
  expect(noteLink()).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('get_knowledge_item', expect.anything());
});

it('has three named workspaces and groups knowledge navigation and articles in one panel', async () => {
  const router = await openWorkspace('/');
  expect(mount.querySelectorAll('nav a')).toHaveLength(3);
  expect(clipboardLink().getAttribute('aria-current')).toBe('page');
  const knowledgeLink = mount.querySelector<HTMLAnchorElement>('a[href="/knowledge"]')!;
  expect(knowledgeLink.getAttribute('aria-label')).toBe('knowledge.tabKnowledge');
  await act(async () => knowledgeLink.click());
  expect(router.state.location.pathname).toBe('/knowledge');
  expect(knowledgeLink.getAttribute('aria-current')).toBe('page');
  const panel = mount.querySelector('aside[aria-label="knowledge.tabKnowledge"]');
  expect(panel?.querySelector('input')).not.toBeNull();
  expect(panel?.textContent).toContain('测试分组');
  expect(panel?.querySelector('button[aria-label="knowledge.newGroup"]')).not.toBeNull();
  expect(panel?.querySelector('button[aria-label="knowledge.aiAssistant"]')).toBeNull();
  expect(panel?.contains(noteLink())).toBe(true);
  await act(async () => noteLink().click());
  expect(mount.querySelector('.clipo-editor')).not.toBeNull();
  expect(panel?.querySelector('.clipo-editor')).toBeNull();
});

it('expands groups independently and opens article bodies only when clicked', async () => {
  await openWorkspace('/knowledge');
  const firstGroup = groupToggle('测试分组');
  const secondGroup = groupToggle('第二分组');
  expect(firstGroup?.getAttribute('aria-expanded')).toBe('true');
  expect(secondGroup?.getAttribute('aria-expanded')).toBe('false');
  expect(invoke).not.toHaveBeenCalledWith('get_knowledge_item', expect.anything());
  expect(invoke).not.toHaveBeenCalledWith('list_knowledge_items', expect.anything());
  await act(async () => secondGroup.click());
  const secondLink = mount.querySelector<HTMLButtonElement>(`button[title="${second.title}"]`)!;
  expect(
    document.getElementById(firstGroup.getAttribute('aria-controls')!)?.contains(noteLink())
  ).toBe(true);
  expect(
    document.getElementById(secondGroup.getAttribute('aria-controls')!)?.contains(secondLink)
  ).toBe(true);
  await act(async () => secondLink.click());
  expect(invoke).toHaveBeenCalledWith('get_knowledge_item', { id: 2 });
  const editor = mount.querySelector('.clipo-editor');
  expect(editor).not.toBeNull();
  await act(async () => firstGroup.click());
  expect(firstGroup.getAttribute('aria-expanded')).toBe('false');
  expect(secondGroup.getAttribute('aria-expanded')).toBe('true');
  expect(mount.querySelector('.clipo-editor')).toBe(editor);
});

it('asks for a group before saving clipboard content and creates it exactly once', async () => {
  useClipboardToKnowledgeStore.getState().setPendingContent('来自剪贴板的正文');
  await openWorkspace('/knowledge');
  expect(invoke).not.toHaveBeenCalledWith('create_knowledge_item', expect.anything());
  const dialog = document.querySelector('[role="dialog"]');
  const choice = dialog?.querySelector<HTMLButtonElement>('button[data-group-id="6"]');
  expect(choice).not.toBeNull();
  await act(async () => choice?.click());
  expect(invoke).toHaveBeenCalledWith(
    'create_knowledge_item',
    expect.objectContaining({
      content: '来自剪贴板的正文',
      sourceKind: 'clipboard',
      knowledgeGroupId: 6,
    })
  );
  expect(
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_knowledge_item')
  ).toHaveLength(1);
  expect(useClipboardToKnowledgeStore.getState().pendingContent).toBeNull();
});

it('offers document creation on the group row, without all or ungrouped destinations', async () => {
  await openWorkspace('/knowledge');
  expect(mount.textContent).not.toContain('knowledge.allKnowledge');
  expect(mount.textContent).not.toContain('knowledge.ungrouped');
  expect(mount.querySelector('button[aria-label="knowledge.newKnowledge"]')).toBeNull();
  const folder = groupToggle('第二分组');
  const add = folder.parentElement!.querySelector<HTMLButtonElement>(
    'button[aria-label="knowledge.newInGroup"]'
  );
  expect(add).not.toBeNull();
  await act(async () => add?.click());
  expect(invoke).toHaveBeenCalledWith(
    'create_knowledge_item',
    expect.objectContaining({ knowledgeGroupId: 2 })
  );
  expect(folder.getAttribute('aria-expanded')).toBe('true');
  expect(
    document
      .getElementById(folder.getAttribute('aria-controls')!)
      ?.querySelector('button[title="knowledge.newKnowledge"]')
      ?.getAttribute('aria-current')
  ).toBe('true');
});

it('shows search matches in their group without switching the open article', async () => {
  await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const editor = mount.querySelector('.clipo-editor');
  const input = mount.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'match');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
        query: 'match',
        offset: 0,
        limit: 5,
      })
    )
  );
  const folder = groupToggle('第二分组');
  expect(folder.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(folder.getAttribute('aria-controls')!)?.textContent).toContain(
    second.title
  );
  expect(groupToggle('测试分组')).toBeUndefined();
  expect(mount.querySelector('.clipo-editor')).toBe(editor);
});

it('keeps the draft when folding a group and asks before replacing it with another article', async () => {
  await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const disclosure = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
  await act(async () => disclosure.click());
  await act(async () => groupToggle('测试分组').click());
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => groupToggle('第二分组').click());
  await act(async () =>
    mount.querySelector<HTMLButtonElement>(`button[title="${second.title}"]`)!.click()
  );
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('get_knowledge_item', { id: 2 });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!.click()
  );
  expect(mount.querySelector('.clipo-details-toggle')).toBe(disclosure);
});

it('keeps the edited draft on cancel and leaves only after discard is confirmed', async () => {
  const router = await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  const disclosure = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
  await act(async () => disclosure.click());
  await act(async () => clipboardLink().click());
  expect(router.state.location.pathname).toBe('/knowledge');
  const dialog = () => document.querySelector('[role="alertdialog"]');
  const button = (slot: string) =>
    dialog()?.querySelector<HTMLButtonElement>(`[data-slot="${slot}"]`);
  expect(dialog()).not.toBeNull();
  await act(async () => button('alert-dialog-cancel')?.click());
  expect(dialog()).toBeNull();
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  await act(async () => clipboardLink().click());
  await act(async () => button('alert-dialog-action')?.click());
  expect(router.state.location.pathname).toBe('/');
  expect(invoke).not.toHaveBeenCalledWith('update_knowledge_item', expect.anything());
});

it('allows leaving a clean note without a discard prompt', async () => {
  const router = await openWorkspace('/knowledge');
  await act(async () => noteLink().click());
  await act(async () => clipboardLink().click());
  expect(router.state.location.pathname).toBe('/');
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it('keeps a draft mounted when collapsing the sidebar and blocks leaving it via Back', async () => {
  const router = await openWorkspace('/');
  const button = (label: string) =>
    mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => mount.querySelector<HTMLAnchorElement>('a[href="/knowledge"]')!.click());
  await act(async () => noteLink().click());
  const editor = mount.querySelector('.clipo-editor');
  const disclosure = editor?.querySelector<HTMLButtonElement>('.clipo-details-toggle');
  await act(async () => disclosure?.click());
  await act(async () => button('knowledge.collapseSidebar').click());
  expect(mount.querySelector<HTMLElement>('#workspace-sidebar')?.hidden).toBe(true);
  expect(mount.querySelector('.clipo-editor')).toBe(editor);
  expect(disclosure?.getAttribute('aria-expanded')).toBe('false');

  await act(async () => button('actions.goBack').click());
  expect(router.state.location.pathname).toBe('/knowledge');
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')?.click()
  );
  await act(async () => button('knowledge.expandSidebar').click());
  expect(mount.querySelector<HTMLElement>('#workspace-sidebar')?.hidden).toBe(false);
  expect(mount.querySelector('.clipo-editor')).toBe(editor);
});
