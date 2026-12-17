// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import fixture from '../../../plugin-sdk/packages.fixture.json';
import type { PackageEntry } from '../../../plugin-sdk/signed';
import { PluginPreview } from './PluginPreview';
import { MemoryRouter, Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import { WorkspaceRail } from '@/components/WorkspaceRail';
import { PluginsPage } from './PluginSettings';
import { WorkspaceProposal } from './WorkspaceProposal';
import { pluginStores, usePluginStore } from './pluginStore';

const signedRows = JSON.parse(fixture.payload) as PackageEntry[];
const officialViews = signedRows.filter((row) => row.publisher === 'clipo');

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

let root: Root;
const entry = { id: 7, content: '[1]', kind: 'text', timestamp: '', note: 'private' };
const click = async (key: string) => {
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === key);
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(invoke).mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  for (const store of Object.values(pluginStores)) store.setState(store.getInitialState());
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('restores installation state and grants access on enable', async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce('available')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('enabled')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('available');
  await usePluginStore.getState().refresh();
  await act(async () =>
    root.render(
      <MemoryRouter>
        <PluginsPage />
      </MemoryRouter>
    )
  );
  expect(document.querySelector('[data-plugin="json"]')).toBeNull();
  expect(document.body.textContent).toContain('plugins.noneInstalled');
  await click('plugins.market');
  expect(pluginStores).not.toHaveProperty('selection');
  expect(document.body.textContent).not.toContain('plugins.selection');
  for (const action of ['install', 'enable', 'disable', 'uninstall']) {
    await click('plugins.' + action);
    expect(invoke).toHaveBeenLastCalledWith('plugin_change', { action, local: null });
  }
  expect(usePluginStore.getState().status).toBe('available');
  expect(document.querySelector('[data-plugin="json"]')).toBeNull();
  expect(document.body.textContent).toContain('plugins.noneInstalled');
});

it('renders output as text and only submits a token after confirmation', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('<b>result</b>').mockResolvedValue(undefined);
  const done = vi.fn();
  await act(async () => root.render(<PluginPreview item={entry} close={vi.fn()} done={done} />));
  expect(document.querySelector('pre')?.textContent).toBe('<b>result</b>');
  expect(document.querySelector('pre b')).toBeNull();
  const token = (vi.mocked(invoke).mock.calls[0][1] as { token: string }).token;
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('plugin_preview', { token, id: 7, text: '[1]' });
  await click('plugins.copy');
  expect(invoke).toHaveBeenLastCalledWith('plugin_confirm', { token });
  expect(done).toHaveBeenCalledOnce();
});

it('cancels a pending preview on unmount and ignores late replies', async () => {
  let resolve!: (text: string) => void;
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      })
    )
    .mockResolvedValue(undefined);
  await act(async () => root.render(<PluginPreview item={entry} close={vi.fn()} />));
  await act(async () => root.render(null));
  await act(async () => resolve('late'));
  expect(invoke).toHaveBeenLastCalledWith('plugin_cancel', { token: expect.any(String) });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(document.querySelector('pre')).toBeNull();
});

it('offers formatting only on eligible entries and never reopens a revoked preview', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const { QuickActionMenu } = await import('@/components/QuickActionMenu');
  vi.mocked(invoke).mockResolvedValue('formatted');
  usePluginStore.setState({ status: 'enabled' });
  const openMenu = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  };
  const format = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (node) => node.textContent === 'plugins.format'
    );
  await act(async () => root.render(<QuickActionMenu item={{ ...entry, is_sensitive: true }} />));
  await openMenu();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(format()).toBeUndefined();
  await act(async () => root.render(<QuickActionMenu item={entry} />));
  await act(async () => format()!.click());
  expect(document.querySelector('pre')?.textContent).toBe('formatted');
  await act(async () => usePluginStore.setState({ status: 'disabled' }));
  await act(async () => usePluginStore.setState({ status: 'enabled' }));
  expect(document.querySelector('pre')).toBeNull();
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'plugin_preview')).toHaveLength(1);
});

it('dispatches one proposal under Strict Mode and confirms only the Rust token', async () => {
  const created = vi.fn();
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'workspace_preview')
      return { token: 'rust-token', title: '2026-12-14', text: '# 2026-12-14\n\n' };
    if (cmd === 'workspace_confirm') return 12;
  });
  const group = {
    id: 3,
    name: 'Daily',
    icon: 'folder',
    color: '',
    created_at: '',
    updated_at: '',
    sort_order: 0,
  };
  await act(async () =>
    root.render(
      <StrictMode>
        <WorkspaceProposal target={{ kind: 'daily', group, created }} close={vi.fn()} />
      </StrictMode>
    )
  );
  const calls = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'workspace_preview');
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toEqual({
    request: expect.any(String),
    target: { kind: 'daily', group: 3, name: 'Daily' },
  });
  expect(created).not.toHaveBeenCalled();
  await click('plugins.create');
  expect(invoke).toHaveBeenLastCalledWith('workspace_confirm', { token: 'rust-token' });
  expect(created).toHaveBeenCalledWith(12);
});

it('does not apply a selection after revocation', async () => {
  const replace = vi.fn();
  let authorized = true;
  vi.mocked(invoke)
    .mockResolvedValueOnce({ token: 'selection', title: null, text: 'ABC' })
    .mockResolvedValue(null);
  await act(async () =>
    root.render(
      <WorkspaceProposal
        target={{
          kind: 'selection',
          title: 'Test',
          authorized: () => authorized,
          selection: { text: 'abc', focus: vi.fn(), replace },
        }}
        close={vi.fn()}
      />
    )
  );
  expect(invoke).toHaveBeenCalledWith('workspace_preview', {
    request: expect.any(String),
    target: { kind: 'selection', text: 'abc' },
  });
  authorized = false;
  await click('plugins.apply');
  expect(replace).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
});

it('uses shared actions for Daily Notes without affecting JSON Format', async () => {
  const plugin = 'daily';
  const store = pluginStores[plugin];
  store.setState({ status: 'available', busy: false, error: false });
  vi.mocked(invoke)
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('enabled')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('available');
  await act(async () =>
    root.render(
      <MemoryRouter>
        <PluginsPage />
      </MemoryRouter>
    )
  );
  expect(document.querySelector('[data-plugin="daily"]')).toBeNull();
  await click('plugins.market');
  expect(document.querySelectorAll(`[data-plugin="${plugin}"] input[type=file]`)).toHaveLength(1);
  for (const action of ['install', 'enable', 'disable', 'uninstall']) {
    await click('plugins.' + action);
    expect(invoke).toHaveBeenLastCalledWith('plugin_change', { plugin, action, local: null });
    expect(usePluginStore.getState().status).toBeNull();
  }
  expect(store.getState().status).toBe('available');
  await act(async () => store.setState({ status: null }));
});

it('checks catalog bytes, installs disabled, binds approval and preview to a digest', async () => {
  const { useLocalPlugins, catalog, marketSource } = await import('./localStore');
  const row = catalog[0];
  const source = await marketSource(row);
  await expect(marketSource({ ...row, sha256: '0'.repeat(64) })).rejects.toThrow('integrity');
  const plugin = {
    name: row.name,
    id: row.id,
    digest: row.sha256,
    version: row.version,
    versions: [row.version],
    enabled: false,
  };
  const enabled = { ...plugin, enabled: true };
  vi.mocked(invoke)
    .mockResolvedValueOnce([plugin])
    .mockResolvedValueOnce([enabled])
    .mockResolvedValueOnce('1')
    .mockResolvedValue(undefined);
  const { LocalPlugins } = await import('./LocalPlugins');
  await act(async () =>
    root.render(
      <MemoryRouter>
        <LocalPlugins />
      </MemoryRouter>
    )
  );
  await click('plugins.market');
  await act(async () => {
    const install = [...document.querySelectorAll('button')].find(
      (el) => el.textContent === 'plugins.install'
    )!;
    install.click();
    await vi.waitFor(() => expect(useLocalPlugins.getState().entries).toEqual([plugin]));
  });
  expect(invoke).toHaveBeenCalledWith('local_plugins', { action: { action: 'install', source } });
  await click('plugins.enable');
  expect(invoke).toHaveBeenLastCalledWith('local_plugins', {
    action: { action: 'enable', id: row.id, digest: row.sha256 },
  });
  await act(async () =>
    root.render(<PluginPreview item={entry} local={enabled} close={vi.fn()} />)
  );
  expect(invoke).toHaveBeenLastCalledWith('plugin_preview', {
    token: expect.any(String),
    id: 7,
    text: '[1]',
    local: { id: row.id, digest: row.sha256 },
  });
  expect(document.querySelector('pre')?.textContent).toBe('1');
  useLocalPlugins.setState({ entries: [] });
});

it('opens the native picker only for a supported editor and never enables on import', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ status: 'disabled', version: '1.4.0', fallback: null });
  await usePluginStore.getState().importView();
  expect(invoke).not.toHaveBeenCalled();
  await pluginStores.canvas.getState().importView();
  expect(invoke).toHaveBeenCalledWith('import_plugin_view', { plugin: 'canvas' });
  expect(pluginStores.canvas.getState().status).toBe('disabled');
});

it('shows the selected editor version, retains state on a bad update and requires fresh grants', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const store = pluginStores.canvas;
  const original: { status: string; version: string; fallback: string | null } = {
    status: 'disabled',
    version: '1.4.0',
    fallback: null,
  };
  const updated = { status: 'disabled', version: '1.4.1', fallback: '1.4.0' };
  vi.mocked(invoke).mockResolvedValueOnce(original);
  await store.getState().refresh();
  expect(invoke).toHaveBeenCalledWith('editor_release', { plugin: 'canvas' });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <PluginsPage />
      </MemoryRouter>
    )
  );
  const card = document.querySelector('[data-plugin="canvas"]')!;
  const press = async (key: string) => {
    const btn = [...card.querySelectorAll('button')].find((b) => b.textContent === key);
    expect(btn?.disabled).toBe(false);
    await act(async () => btn!.click());
  };
  vi.mocked(invoke).mockRejectedValueOnce('integrity');
  await press('plugins.viewFile');
  expect(store.getState()).toMatchObject({ ...original, error: true });
  vi.mocked(invoke).mockResolvedValueOnce(original).mockResolvedValueOnce(updated);
  await press('plugins.viewFile');
  expect(store.getState()).toMatchObject(original);
  await press('plugins.viewFile');
  expect(card.textContent).toContain('1.4.1');
  expect(card.textContent).toContain('plugins.enable');
  vi.mocked(invoke)
    .mockResolvedValueOnce('enabled')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce(original);
  await press('plugins.enable');
  expect(card.textContent).not.toContain('plugins.viewRollback');
  await press('plugins.disable');
  await press('plugins.viewRollback');
  expect(invoke).toHaveBeenLastCalledWith('rollback_plugin_view', { plugin: 'canvas' });
  expect(store.getState()).toMatchObject(original);
  expect(card.textContent).toContain('1.4.0');
  vi.restoreAllMocks();
});

it('only refreshes on demand, keeps the last verified list and refuses corrupt downloads', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const { LocalPlugins } = await import('./LocalPlugins');
  const previous = useLocalPlugins.getState();
  const row = signedRows[0];
  const invokeMock = vi
    .mocked(invoke)
    .mockResolvedValueOnce(signedRows)
    .mockRejectedValueOnce('signature')
    .mockRejectedValueOnce('integrity')
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <LocalPlugins />
        </MemoryRouter>
      )
    );
    await click('plugins.market');
    expect(invoke).not.toHaveBeenCalled();
    await click('plugins.refreshMarket');
    expect(invoke).toHaveBeenCalledWith('plugin_market', { cached: false });
    const live = useLocalPlugins.getState().market;
    expect(live.online).toBe(true);
    expect(document.body.textContent).not.toContain('plugins.officialCatalog');
    expect(document.body.textContent).toContain('plugins.submitPlugin');
    await click('plugins.refreshMarket');
    expect(document.body.textContent).toContain('plugins.refreshFailed');
    expect(useLocalPlugins.getState().market).toBe(live);
    await act(async () => useLocalPlugins.getState().update(live.rows[0]));
    expect(invoke).toHaveBeenCalledWith('download_text_plugin', {
      progress: expect.anything(),
      id: row.id,
      version: row.version,
    });
    expect(useLocalPlugins.getState().error).toBe('integrity');
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'local_plugins')).toEqual([
      ['local_plugins', { action: null }],
    ]);
    await act(async () => useLocalPlugins.getState().update(live.rows[0]));
    expect(invoke).toHaveBeenLastCalledWith('download_text_plugin', {
      progress: expect.anything(),
      id: row.id,
      version: row.version,
    });
  } finally {
    await act(async () => useLocalPlugins.setState(previous));
  }
});

it.each(['canvas', 'drawio'] as const)(
  'installs and updates %s through the market with explicit authorization',
  async (id) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { useLocalPlugins } = await import('./localStore');
    const store = pluginStores[id];
    const original = store.getState();
    const previous = useLocalPlugins.getState();
    const row = officialViews.find((r) => r.id === 'clipo.' + id)!;
    const fallback = id === 'canvas' ? '1.4.0' : '1.1.0';
    const updated = { status: 'disabled', version: row.version, fallback };
    const mock = vi.mocked(invoke);
    try {
      store.setState({ status: 'available', version: null, fallback: null, error: false });
      useLocalPlugins.setState({ error: 'unsupported' });
      mock.mockResolvedValueOnce([row]);
      await act(async () =>
        root.render(
          <MemoryRouter>
            <PluginsPage />
          </MemoryRouter>
        )
      );
      await click('plugins.market');
      expect(mock).not.toHaveBeenCalled();
      await click('plugins.refreshMarket');
      expect(mock).toHaveBeenCalledWith('plugin_market', { cached: false });
      const card = document.querySelector('[data-market-editor="' + id + '"]')!;
      expect(card.textContent).toContain(row.name);
      expect(card.textContent).toContain('plugins.downloadInstall');
      let done!: (value: unknown) => void;
      mock.mockImplementationOnce((_, args) => {
        (args as { progress: { onmessage: (n: number) => void } }).progress.onmessage(40);
        return new Promise((resolve) => {
          done = resolve;
        });
      });
      await click('plugins.downloadInstall');
      expect(card.textContent).toContain('40%');
      expect(mock).toHaveBeenLastCalledWith('download_plugin_view', {
        plugin: id,
        version: row.version,
        progress: expect.anything(),
      });
      await act(async () => done(updated));
      expect(store.getState()).toMatchObject(updated);
      expect(card.textContent).toContain('plugins.enable');
      expect(mock).toHaveBeenCalledTimes(2);
      await act(async () =>
        store.setState({ status: 'enabled', version: fallback, fallback: null })
      );
      expect(card.textContent).toContain('plugins.viewDisableFirst');
      expect(card.textContent).not.toContain('plugins.downloadUpdate');
      mock
        .mockResolvedValueOnce('disabled')
        .mockRejectedValueOnce('integrity')
        .mockResolvedValueOnce(updated);
      await click('plugins.disable');
      await click('plugins.downloadUpdate');
      expect(store.getState()).toMatchObject({
        status: 'disabled',
        version: fallback,
        progress: null,
        error: true,
      });
      await click('plugins.downloadUpdate');
      expect(store.getState()).toMatchObject({ ...updated, error: false });
      await click('plugins.installed');
      expect(document.querySelector('[data-plugin="' + id + '"]')?.textContent).toContain(
        'plugins.viewRollback'
      );
    } finally {
      await act(async () => {
        store.setState(original);
        useLocalPlugins.setState(previous);
      });
      vi.restoreAllMocks();
    }
  }
);

it.each(['canvas', 'drawio'] as const)(
  'requires a package for %s and never assumes an embedded version or rollback',
  async (id) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const { useLocalPlugins } = await import('./localStore');
    const store = pluginStores[id];
    const original = store.getState();
    const previous = useLocalPlugins.getState();
    const row = officialViews.find((r) => r.id === 'clipo.' + id)!;
    try {
      store.setState({ status: 'available', version: null, fallback: null, error: false });
      await act(async () =>
        root.render(
          <MemoryRouter>
            <PluginsPage />
          </MemoryRouter>
        )
      );
      expect(document.querySelector('[data-plugin]')).toBeNull();
      expect(document.body.textContent).not.toContain('plugins.viewFile');
      expect(document.body.textContent).toContain('plugins.noneInstalled');
      await store.getState().change('install');
      expect(invoke).not.toHaveBeenCalled();
      await act(async () =>
        store.setState({ status: 'missing', version: row.version, fallback: null })
      );
      expect(document.querySelector('[data-plugin]')).toBeNull();
      await click('plugins.market');
      const card = document.querySelector('[data-plugin="' + id + '"]')!;
      expect(card.textContent).toContain('plugins.missingHelp');
      expect(card.textContent).not.toContain('plugins.enable');
      expect(document.body.textContent).toContain('plugins.importPackage');
      expect(invoke).not.toHaveBeenCalled();
      vi.mocked(invoke)
        .mockResolvedValueOnce(officialViews)
        .mockResolvedValueOnce({ status: 'disabled', version: row.version, fallback: null });
      await click('plugins.refreshMarket');
      expect(document.querySelector('[data-plugin="' + id + '"]')).toBeNull();
      expect(document.body.textContent).toContain('plugins.importPackage');
      const download = document.querySelector<HTMLButtonElement>(
        '[data-market-editor="' + id + '"] button'
      )!;
      expect(document.body.textContent).toContain('plugins.downloadInstall');
      await act(async () => download.click());
      expect(store.getState().status).toBe('disabled');
      await click('plugins.installed');
      const installed = document.querySelector('[data-plugin="' + id + '"]')!;
      expect(installed.textContent).toContain('plugins.enable');
      expect(installed.textContent).toContain('plugins.viewFile');
      expect(installed.textContent).not.toContain('plugins.viewRollback');
      await click('plugins.market');
      expect(document.querySelectorAll('[data-market-editor]')).toHaveLength(officialViews.length);
    } finally {
      await act(async () => {
        store.setState(original);
        useLocalPlugins.setState(previous);
      });
      vi.restoreAllMocks();
    }
  }
);

it('lists and searches installed plugins together without grouping by source', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const previous = useLocalPlugins.getState();
  try {
    useLocalPlugins.setState({
      entries: [
        {
          id: 'demo.words',
          name: 'Word Count',
          version: '1.0.0',
          enabled: true,
          versions: ['1.0.0'],
          digest: 'abc',
        },
      ],
    });
    pluginStores.json.setState({ status: 'available' });
    pluginStores.daily.setState({ status: 'enabled' });
    pluginStores.canvas.setState({ status: 'disabled', version: '1.4.1' });
    pluginStores.drawio.setState({ status: 'available' });
    await act(async () =>
      root.render(
        <MemoryRouter>
          <PluginsPage />
        </MemoryRouter>
      )
    );
    expect(document.querySelectorAll('[data-plugin]')).toHaveLength(2);
    expect(document.body.textContent).toContain('Word Count');
    expect(document.body.textContent).not.toMatch(
      /plugins\.(drawingEditors|bundled|available|empty)/
    );
    const input = document.querySelector<HTMLInputElement>('input[aria-label="plugins.search"]')!;
    const search = (query: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          query
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await search('clipo.canvas');
    expect(document.querySelector('[data-plugin="canvas"]')?.textContent).toContain(
      'plugins.enable'
    );
    expect(document.body.textContent).not.toContain('Word Count');
    await search('words');
    expect(document.querySelector('[data-plugin]')).toBeNull();
    expect(document.body.textContent).toContain('Word Count');
    await search('drawio');
    expect(document.body.textContent).toContain('plugins.empty');
    await click('plugins.market');
    expect(document.querySelector('[data-plugin="json"]')).not.toBeNull();
    expect(document.querySelector('[data-plugin="drawio"]')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    await act(async () => useLocalPlugins.setState(previous));
  }
});

it.each(['text', 'standalone', 'clipo.canvas', 'clipo.drawio'])(
  'uses one native picker for %s without a catalog request or automatic grant',
  async (id) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const { useLocalPlugins } = await import('./localStore');
    const previous = useLocalPlugins.getState();
    const mock = vi.mocked(invoke);
    const local = id === 'text' || id === 'standalone';
    const item = {
      contributes: id === 'standalone' ? { view: { type: 'standalone' } } : undefined,
      id: 'example.count',
      name: 'Count',
      enabled: false,
      digest: 'abc',
      version: '1.0.0',
      versions: ['1.0.0'],
    };
    try {
      mock
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce('integrity')
        .mockResolvedValueOnce(id)
        .mockResolvedValueOnce(
          local ? [item] : { version: '1.4.1', status: 'disabled', fallback: null }
        );
      await act(async () =>
        root.render(
          <MemoryRouter>
            <PluginsPage />
          </MemoryRouter>
        )
      );
      await click('plugins.market');
      await click('plugins.importPackage');
      expect(document.querySelector('[role=alert]')).toBeNull();
      await click('plugins.importPackage');
      expect(document.body.textContent).toContain('plugins.importFailed');
      await click('plugins.importPackage');
      expect(mock.mock.calls.map(([command]) => command)).toEqual([
        'import_plugin_package',
        'import_plugin_package',
        'import_plugin_package',
        local ? 'local_plugins' : 'editor_release',
      ]);
      expect(document.body.textContent).toContain('plugins.enable');
      expect(document.body.textContent).toContain('plugins.importPackage');
      if (id === 'standalone') {
        expect(document.body.textContent).toContain('plugins.standaloneScope');
        expect(document.body.textContent).not.toContain('plugins.localScope');
      }
      if (local) expect(document.body.textContent).toContain('Count');
      else
        expect(document.querySelector('[data-plugin="' + id.split('.')[1] + '"]')).not.toBeNull();
    } finally {
      await act(async () => useLocalPlugins.setState(previous));
      vi.restoreAllMocks();
    }
  }
);

it('restores the verified catalog without downloading and retains it on refresh failure', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const previous = useLocalPlugins.getState();
  try {
    vi.mocked(invoke).mockResolvedValueOnce(signedRows).mockRejectedValueOnce('signature');
    await previous.refreshMarket(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('plugin_market', { cached: true });
    const restored = useLocalPlugins.getState().market;
    expect(restored.views).toEqual(officialViews);
    expect(restored.rows).toEqual([signedRows[0]]);
    await previous.refreshMarket();
    expect(useLocalPlugins.getState().refreshFailed).toBe(true);
    expect(useLocalPlugins.getState().market).toBe(restored);
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    useLocalPlugins.setState(previous);
  }
});

it('counts only newer verified releases and keeps text download progress across navigation', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const previous = useLocalPlugins.getState();
  const text = signedRows.find((row) => row.publisher !== 'clipo')!;
  const current = {
    id: text.id,
    name: text.name,
    version: '0.9.0',
    versions: ['0.9.0'],
    digest: 'old',
    enabled: false,
  };
  const canvas = officialViews.find((row) => row.id === 'clipo.canvas')!;
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  try {
    pluginStores.canvas.setState({ status: 'enabled', version: '1.4.0' });
    pluginStores.drawio.setState({ status: 'available' });
    useLocalPlugins.setState({
      entries: [current],
      market: { online: true, rows: [text], views: officialViews },
    });
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <>
              <WorkspaceRail />
              <Outlet />
            </>
          ),
          children: [
            { index: true, element: <div>Clipboard</div> },
            { path: 'plugins', element: <PluginsPage /> },
          ],
        },
      ],
      { initialEntries: ['/plugins?tab=updates'] }
    );
    await act(async () => root.render(<RouterProvider router={router} />));
    const link = () => document.querySelector('a[href="/plugins"]')!;
    expect(link().textContent).toBe('2');
    expect(document.querySelectorAll('article')).toHaveLength(2);
    expect(document.querySelector('[data-market-editor="drawio"]')).toBeNull();
    expect(document.querySelector('[data-market-editor="canvas"]')?.textContent).toContain(
      'plugins.viewDisableFirst'
    );
    expect(invoke).not.toHaveBeenCalled();

    let finish!: (result: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce((_, args) => {
      (args as { progress: { onmessage: (n: number) => void } }).progress.onmessage(47);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await click('plugins.update');
    expect(document.body.textContent).toContain('47%');
    await act(async () => router.navigate('/'));
    expect(document.body.textContent).toContain('Clipboard');
    await act(async () => router.navigate(-1));
    expect(document.body.textContent).toContain('47%');
    await act(async () =>
      finish([
        {
          ...current,
          version: text.version,
          digest: text.contentSha256,
          versions: ['0.9.0', text.version],
        },
      ])
    );
    expect(link().textContent).toBe('1');
    expect(router.state.location.search).toBe('?tab=updates');
    expect(document.querySelector('details')?.textContent).toContain('plugins.switchVersion');
    await act(async () =>
      pluginStores.canvas.setState({ status: 'disabled', version: canvas.version })
    );
    expect(link().textContent).toBe('');
    expect(document.body.textContent).toContain('plugins.noUpdates');
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => useLocalPlugins.setState(previous));
    vi.restoreAllMocks();
  }
});

it('leaves the selected tab alone when a market download finishes in the background', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const previous = useLocalPlugins.getState();
  const text = signedRows.find((row) => row.publisher !== 'clipo')!;
  try {
    useLocalPlugins.setState({
      entries: [],
      market: { online: true, rows: [text], views: [] },
    });
    let finish!: (result: unknown) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/plugins?tab=market']}>
          <PluginsPage />
        </MemoryRouter>
      )
    );
    await click('plugins.install');
    await click('plugins.updates');
    expect(document.querySelector('progress')).not.toBeNull();
    await act(async () =>
      finish([{ ...text, digest: text.contentSha256, versions: [text.version], enabled: false }])
    );
    expect(document.querySelector('progress')).toBeNull();
    expect(document.body.textContent).toContain('plugins.noUpdates');
    await click('plugins.installed');
    expect(document.body.textContent).toContain(text.name);
  } finally {
    await act(async () => useLocalPlugins.setState(previous));
  }
});

it('opens plugin metadata without enabling it or trusting a same-ID local file', async () => {
  const { useLocalPlugins } = await import('./localStore');
  const previous = useLocalPlugins.getState();
  const text = signedRows.find((row) => row.publisher !== 'clipo')!;
  try {
    useLocalPlugins.setState({
      market: { online: true, rows: [text], views: [] },
      entries: [
        {
          id: text.id,
          name: text.name,
          version: text.version,
          digest: 'other',
          enabled: false,
          versions: [text.version],
        },
      ],
    });
    await act(async () =>
      root.render(
        <MemoryRouter>
          <PluginsPage />
        </MemoryRouter>
      )
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('article button[aria-label^="plugins.details"]')!
        .click()
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('plugins.unknownPublisher');
    expect(dialog.textContent).toContain(text.version);
    expect(dialog.textContent).toContain('selectedText');
    expect(dialog.textContent).toContain(text.id);
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    await act(async () => useLocalPlugins.setState(previous));
  }
});
