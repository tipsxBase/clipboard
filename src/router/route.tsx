import { createMemoryRouter, RouteObject } from 'react-router-dom';
import { RootLayout } from '@/components/root-layout';
import { ClipboardPage } from '@/features/clipboard/pages/ClipboardPage';
const routes: RouteObject[] = [
  {
    path: '/',
    element: <RootLayout />,
    children: [
      {
        index: true,
        element: <ClipboardPage />,
      },
      {
        path: 'settings/:section?',
        lazy: async () => {
          const { SettingsPage } = await import('@/features/settings/SettingsPage');
          return { Component: SettingsPage };
        },
      },
      {
        path: 'plugins',
        lazy: async () => {
          const { PluginsPage } = await import('@/features/plugins/PluginSettings');
          return { Component: PluginsPage };
        },
      },
      {
        path: 'extensions/:instanceId?',
        lazy: async () => {
          const { WorkspacePage } = await import('@/features/workspace/WorkspacePage');
          return { Component: WorkspacePage };
        },
      },
      {
        path: 'chat',
        lazy: async () => {
          const { ChatPage } = await import('@/features/chat/ChatPage');
          return { Component: ChatPage };
        },
      },
      {
        path: 'knowledge',
        lazy: async () => {
          const { KnowledgePage } = await import('@/features/knowledge/pages/KnowledgePage');
          return { Component: KnowledgePage };
        },
      },
      {
        path: 'knowledge/trash',
        lazy: async () => {
          const { KnowledgeTrashPage } =
            await import('@/features/knowledge/pages/KnowledgeTrashPage');
          return { Component: KnowledgeTrashPage };
        },
      },
    ],
  },
];

const memoryRouter = createMemoryRouter(routes);

export default memoryRouter;
