// Only the order and inclusion of known controls are configurable. Their
// labels, confirmation prompts and input actions belong to the loaded shell.
export const CONFIRM_KEYS = new Set(['ctrl+c', 'ctrl+d', 'ctrl+z']);

function keypadButtons(keypad) {
  const buttons = new Map([...keypad.children].map((button) => [button.dataset.inputKey, button]));
  for (const key of ['ctrl+a', 'ctrl+d', 'ctrl+e', 'ctrl+l', 'ctrl+u', 'ctrl+w', 'ctrl+z']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.inputKey = key;
    button.textContent = `Ctrl+${key.at(-1).toUpperCase()}`;
    if (CONFIRM_KEYS.has(key)) button.className = 'danger-key';
    buttons.set(key, button);
  }
  return buttons;
}

function loadStyle(link, previous, revision, retry, signal) {
  const url = new URL(previous.href);
  url.searchParams.set('hot', revision);
  // An empty 200 response can stay in the HTTP cache for five minutes.
  if (retry) url.searchParams.set('retry', retry);
  else url.searchParams.delete('retry');
  link.href = url.href;
  // Keep the entire old cascade active until both replacements are ready.
  link.media = 'not all';
  return new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = reject;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    previous.after(link);
  });
}

export function setupUiUpdates({ busy, applied }) {
  const shell = Number(new URL(document.querySelector('script[type="module"]').src).searchParams.get('v'));
  const panel = document.getElementById('terminal-keys');
  const keypad = panel.querySelector('.keypad');
  const buttons = keypadButtons(keypad);
  let styles = [...document.querySelectorAll('head link[rel="stylesheet"]')];
  let revision = 0;
  let retry = 0;
  let active = false;
  let deferred = false;
  let timer;
  let request;

  function canApply() {
    if (panel.hidden && !busy()) return true;
    deferred = true;
    return false;
  }

  async function check() {
    if (!active || request) return;
    clearTimeout(timer);
    timer = setTimeout(check, 30_000);
    if (!canApply()) return;
    deferred = false;

    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), 8_000);
    let staged = [];
    try {
      const response = await fetch('/ui.json', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
      });
      if (!response.ok) return;
      const config = await response.json();
      if (signal.aborted || config?.shell !== shell) return;
      const { styles: next, keys } = config;
      if (!Number.isSafeInteger(next) || next < revision
          || !Array.isArray(keys) || !keys.length || keys.length > buttons.size
          || new Set(keys).size !== keys.length || keys.some((key) => !buttons.has(key))) return;
      const changeKeys = keys.length !== keypad.childElementCount
        || keys.some((key, index) => buttons.get(key) !== keypad.children[index]);
      const changeStyles = next > revision;
      if ((!changeKeys && !changeStyles) || !canApply()) return;
      if (changeStyles) {
        staged = styles.map((link) => link.cloneNode(false));
        await Promise.all(staged.map((link, i) => loadStyle(link, styles[i], next, retry, signal)));
        if (signal.aborted || !canApply() || staged.some((link) => !link.sheet?.cssRules.length)) return;
        for (const link of staged) link.removeAttribute('media');
        for (const link of styles) link.remove();
        styles = staged;
        staged = [];
        revision = next;
        retry = 0;
      }
      if (changeKeys) keypad.replaceChildren(...keys.map((key) => buttons.get(key)));
      applied(changeStyles);
    } catch {
      // The static manifest is optional. Failed downloads retry on the next
      // check and must never turn a healthy terminal session offline.
    } finally {
      clearTimeout(timeout);
      if (staged.length) retry++;
      for (const link of staged) link.remove();
      if (request === controller) request = null;
    }
  }

  return {
    check,
    resume() {
      if (deferred && canApply()) void check();
    },
    setActive(enabled) {
      if (enabled === active) return;
      active = enabled;
      if (enabled) void check();
      else {
        clearTimeout(timer);
        timer = null;
        deferred = false;
        request?.abort();
        request = null;
      }
    },
  };
}
