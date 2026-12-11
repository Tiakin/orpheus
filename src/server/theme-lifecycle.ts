export function addThemeLifecycleScript(content: string, state: { theme: string; revision: number; server: string; startAnimation: boolean; stopAnimation: boolean }): string {
  const initial = JSON.stringify(state).replaceAll("<", String.raw`\u003c`);
  const script = `<script>
    (() => {
      const initial = ${initial};
      const stream = new EventSource('/api/theme-stream' + location.search);
      let connected = false;
      let started = false;
      let stopping = false;
      let startAnimation = initial.startAnimation;
      let stopAnimation = initial.stopAnimation;

      function start() {
        if (!connected || started || stopping || document.readyState === 'loading') return;
        started = true;
        if (!startAnimation) return;
        const event = new CustomEvent('orpheus:start', { cancelable: true });
        if (window.dispatchEvent(event)) {
          document.documentElement.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
        }
      }

      function clearOverlay() {
        document.documentElement.style.setProperty('background', 'transparent', 'important');
        if (document.body) {
          document.body.style.setProperty('background', 'transparent', 'important');
          document.body.style.setProperty('visibility', 'hidden', 'important');
        }
      }

      async function stop() {
        if (stopping) return;
        stopping = true;
        if (document.readyState === 'loading') {
          await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
        }
        if (!stopAnimation) {
          clearOverlay();
          return;
        }
        const pending = [];
        const event = new CustomEvent('orpheus:stop', {
          cancelable: true,
          detail: { waitUntil: (promise) => pending.push(Promise.resolve(promise)) },
        });
        if (window.dispatchEvent(event)) {
          clearOverlay();
          const wave = document.createElement('span');
          wave.textContent = '👋';
          wave.setAttribute('role', 'img');
          wave.setAttribute('aria-label', 'Goodbye');
          wave.style.cssText = 'position:fixed;left:50%;top:50%;font:normal clamp(32px,12vmin,64px) system-ui,sans-serif;transform:translate(-50%,-50%);transform-origin:70% 70%;pointer-events:none;z-index:2147483647';
          wave.style.setProperty('visibility', 'visible', 'important');
          document.body.appendChild(wave);
          wave.animate([
            { opacity: 0, transform: 'translate(-50%,-50%) scale(0.8) rotate(0deg)', offset: 0 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(0deg)', offset: 0.15 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(18deg)', offset: 0.28 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(-10deg)', offset: 0.4 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(18deg)', offset: 0.52 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(-10deg)', offset: 0.64 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(16deg)', offset: 0.76 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(0deg)', offset: 0.86 },
            { opacity: 0, transform: 'translate(-50%,-50%) scale(0.9) rotate(0deg)', offset: 1 },
          ], { duration: 2000, easing: 'ease-in-out' });
          await new Promise((resolve) => setTimeout(resolve, 2000));
          wave.remove();
        } else {
          const animation = pending.length
            ? Promise.all(pending)
            : new Promise((resolve) => setTimeout(resolve, 1000));
          let timeout;
          try {
            const completed = await Promise.race([
              animation.then(() => true),
              new Promise((resolve) => { timeout = setTimeout(() => resolve(false), 10000); }),
            ]);
            if (!completed) console.warn('Orpheus theme stop animation timed out.');
          } catch (error) {
            console.error('Orpheus theme stop animation failed:', error);
          } finally {
            clearTimeout(timeout);
          }
          clearOverlay();
        }
      }

      document.addEventListener('DOMContentLoaded', start, { once: true });
      stream.addEventListener('theme', (event) => {
        try {
          const current = JSON.parse(event.data);
          if (current.theme !== initial.theme || current.revision !== initial.revision || current.server !== initial.server) {
            stream.close();
            location.reload();
            return;
          }
          startAnimation = current.startAnimation;
          stopAnimation = current.stopAnimation;
          connected = true;
          start();
        } catch (error) {
          console.error('Failed to process theme update:', error);
        }
      });
      stream.addEventListener('stop', () => void stop());
    })();
  </script>`;
  if (/<\/head\s*>/i.test(content)) return content.replace(/<\/head\s*>/i, () => `${script}</head>`);
  if (/<\/body\s*>/i.test(content)) return content.replace(/<\/body\s*>/i, () => `${script}</body>`);
  return content + script;
}
