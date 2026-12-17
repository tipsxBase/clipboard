// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { editorRecord } from '../../../scripts/official-views.mjs';

const page = editorRecord('drawio.package') ?? '';
const adapter = page.slice(
  page.indexOf('<script>') + 8,
  page.indexOf('  window.encodeDrawing ??=')
);

it.skipIf(!page)('ignores stale diagram messages and waits for the current editor before switching', async () => {
  document.body.innerHTML = '<div id="editor"></div>';
  const host = new Function(adapter + '\nreturn window;')();
  const changed = vi.fn();
  const send = (source: Window, event: string, data = {}) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source,
        data: JSON.stringify({ event, ...data }),
      })
    );
  const mount = async () => {
    const ready = host.mountEditor(host.emptyDrawing(), changed);
    const frame = document.querySelector<HTMLIFrameElement>('iframe:last-child')!.contentWindow!;
    const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => {});
    send(frame, 'init');
    expect(JSON.parse(post.mock.calls[0][0])).toMatchObject({ action: 'load', autosave: 1 });
    send(frame, 'load');
    await ready;
    return { frame, post };
  };
  const old = await mount();
  const current = await mount();
  send(old.frame, 'autosave', { xml: '<mxfile/>' });
  expect(changed).not.toHaveBeenCalled();
  const done = host.syncEditor();
  const request = JSON.parse(current.post.mock.calls[current.post.mock.calls.length - 1][0]);
  expect(request.action).toBe('textContent');
  send(current.frame, 'autosave', { xml: '<mxfile><diagram/></mxfile>' });
  send(current.frame, 'textContent', { message: request });
  expect(await done).toBe(true);
  expect(changed).toHaveBeenCalledExactlyOnceWith('<mxfile><diagram/></mxfile>');
  expect(() => host.decodeDrawing('<broken/>')).toThrow();
  expect(() => host.decodeDrawing('{"elements":[]}')).toThrow();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});
