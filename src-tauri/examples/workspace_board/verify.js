// Drive Excalidraw's own tool and interactive canvas in the isolated WebView.
(() => {
  const flush = window.productionFlush;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 100));
  window.flushBoard = async (nonce) => {
    try {
      await wait();
      if (document.querySelector('#title').textContent !== '第二张') throw Error('title');
      const board = document.querySelector('canvas.interactive');
      if (!board) throw Error('canvas');
      if (
        window.upgraded !==
        (document.getElementById('editor').getAttribute('aria-label') === 'Excalidraw')
      ) {
        throw Error('wrong loaded version');
      }
      if (window.seedFixture) {
        document.querySelector('[data-testid="toolbar-rectangle"]').click();
        await wait();
        const rect = board.getBoundingClientRect();
        for (const [type, x] of [
          ['pointerdown', 260],
          ['pointermove', 340],
          ['pointerup', 340],
        ]) {
          board.dispatchEvent(
            new window.PointerEvent(type, {
              pointerId: 1,
              pointerType: 'mouse',
              bubbles: true,
              isPrimary: true,
              button: 0,
              buttons: type === 'pointerup' ? 0 : 1,
              clientX: rect.left + x + (window.upgraded ? 100 : 0),
              clientY: rect.top + x - 100,
            })
          );
          await wait();
        }
      }
      return await flush(nonce);
    } catch (error) {
      console.error(error);
      document.title = 'failed-' + nonce;
    }
  };
})();
