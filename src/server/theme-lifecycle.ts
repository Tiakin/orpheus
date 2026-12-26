export function addThemeLifecycleScript(content: string, state: { theme: string; revision: number; server: string; startAnimation: boolean; stopAnimation: boolean }): string {
  const initial = JSON.stringify(state).replaceAll("<", String.raw`\u003c`);
  const script = `<script>
    (() => {
      const initial = ${initial};
      const stream = new EventSource('/api/theme-stream' + location.search);
      const NativeEventSource = window.EventSource;
      const forwarded = new WeakSet();
      const queuedTracks = new Map();
      let connected = false;
      let started = false;
      let stopping = false;
      let shuttingDown = false;
      let hasTrack = false;
      let sourceExited = false;
      let exitPromise = null;
      let savedStyles = null;
      let exitAnimations = [];
      let startAnimation = initial.startAnimation;
      let stopAnimation = initial.stopAnimation;

      function saveStyle(element, property) {
        return [element, property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)];
      }

      function restoreOverlay() {
        for (const animation of exitAnimations) animation.cancel();
        exitAnimations = [];
        if (!savedStyles) return;
        for (const [element, property, value, priority] of savedStyles) {
          if (value) element.style.setProperty(property, value, priority);
          else element.style.removeProperty(property);
        }
        savedStyles = null;
      }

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
        if (!savedStyles) {
          savedStyles = [saveStyle(document.documentElement, 'background')];
          if (document.body) {
            savedStyles.push(saveStyle(document.body, 'background'), saveStyle(document.body, 'visibility'));
          }
        }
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
        const previousAnimations = sourceExited ? new Set(document.getAnimations()) : null;
        const useDefault = window.dispatchEvent(event);
        if (previousAnimations) {
          exitAnimations = document.getAnimations().filter((animation) => !previousAnimations.has(animation));
        }
        if (useDefault) {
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

      function forwardTrack(source, event) {
        const copy = new MessageEvent('track', {
          data: event.data,
          origin: event.origin,
          lastEventId: event.lastEventId,
        });
        forwarded.add(copy);
        source.dispatchEvent(copy);
      }

      function finishSourceExit() {
        exitPromise = null;
        stopping = false;
        if (shuttingDown) {
          queuedTracks.clear();
          return;
        }
        const queued = [...queuedTracks];
        queuedTracks.clear();
        const latest = queued.at(-1);
        const resumed = latest && JSON.parse(latest[1].data) !== null;
        if (resumed) {
          restoreOverlay();
          sourceExited = false;
          hasTrack = true;
        }
        for (const [source, event] of queued) forwardTrack(source, event);
        if (resumed) {
          started = false;
          start();
        }
      }

      function onTrack(source, event) {
        if (forwarded.has(event) || shuttingDown) return;
        let track;
        try {
          track = JSON.parse(event.data);
        } catch {
          return;
        }
        if (exitPromise) {
          event.stopImmediatePropagation();
          queuedTracks.delete(source);
          queuedTracks.set(source, event);
          return;
        }
        if (track !== null) {
          if (sourceExited) {
            restoreOverlay();
            sourceExited = false;
            hasTrack = true;
            event.stopImmediatePropagation();
            forwardTrack(source, event);
            started = false;
            start();
            return;
          }
          hasTrack = true;
          return;
        }
        if (!hasTrack) return;
        hasTrack = false;
        sourceExited = true;
        event.stopImmediatePropagation();
        queuedTracks.set(source, event);
        exitPromise = stop().catch((error) => {
          console.error('Orpheus theme stop failed:', error);
          clearOverlay();
        }).finally(finishSourceExit);
      }

      window.EventSource = class extends NativeEventSource {
        constructor(url, options) {
          super(url, options);
          const target = new URL(url, location.href);
          if (target.origin === location.origin && target.pathname === '/api/stream') {
            this.addEventListener('track', (event) => onTrack(this, event));
          }
        }
      };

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
      stream.addEventListener('stop', () => {
        shuttingDown = true;
        if (!sourceExited) void stop().catch((error) => {
          console.error('Orpheus theme stop failed:', error);
          clearOverlay();
        });
      });
    })();
  </script>`;
  if (/<head(?:\s[^>]*)?>/i.test(content)) return content.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${script}`);
  if (/<script(?:\s|>)/i.test(content)) return content.replace(/<script(?=\s|>)/i, () => `${script}<script`);
  if (/<\/body\s*>/i.test(content)) return content.replace(/<\/body\s*>/i, () => `${script}</body>`);
  return content + script;
}
