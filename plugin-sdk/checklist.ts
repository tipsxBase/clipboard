import type { ViewHandler, WorkspaceManifest } from './workspace.ts';

export const manifest: WorkspaceManifest = {
  id: 'example.checklist',
  name: '任务清单',
  version: '1.1.0',
  apiVersion: 1,
  permissions: ['workspace.view', 'storage.private'],
  contributes: {
    view: { type: 'collection' },
    activity: { title: '任务清单', icon: 'panels-top-left' },
  },
};

type Task = { title: string; done: boolean };

// This function runs alone in a fresh process. Keep all runtime logic inside it.
export const render: ViewHandler<Task[]> = ({ state, action, values }) => {
  // Only the task array is persisted. Field drafts belong to this session.
  let tasks = state ?? [];
  if (
    !Array.isArray(tasks) ||
    tasks.length > 50 ||
    tasks.some((task) => !task || typeof task.title !== 'string' || typeof task.done !== 'boolean')
  ) {
    throw Error('Invalid task list');
  }
  let title = values.title ?? '';
  if (action === 'add' && title.trim() && tasks.length < 50) {
    tasks = [...tasks, { title: Array.from(title.trim()).slice(0, 120).join(''), done: false }];
    title = '';
  }
  if (action === 'clear') tasks = tasks.filter((task) => !task.done);
  tasks = tasks.map((task, i) => (action === 'toggle-' + i ? { ...task, done: !task.done } : task));
  const done = tasks.filter((task) => task.done).length;
  return {
    state: tasks,
    blocks: [
      { type: 'heading', text: '待办任务' },
      {
        type: 'text',
        text: tasks.length
          ? '已完成 ' + done + ' / ' + tasks.length
          : '添加第一项任务，完成后勾选它。',
      },
      { type: 'field', key: 'title', label: '任务内容', value: title },
      { type: 'button', key: 'add', label: '添加任务' },
      ...(tasks.length === 50
        ? [{ type: 'text' as const, text: '已达 50 项，请先清除已完成任务。' }]
        : []),
      ...tasks.map((task, i) => ({
        type: 'check' as const,
        key: 'toggle-' + i,
        label: task.title,
        checked: task.done,
      })),
      ...(done ? [{ type: 'button' as const, key: 'clear', label: '清除已完成' }] : []),
    ],
  };
};
