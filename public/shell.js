// Presentation preferences belong to this browser, independent of a paired session.
export function setupTheme() {
  const key = 'herdr-mobile-bridge:theme';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const choices = document.querySelectorAll('[data-appearance]');
  let choice = 'system';
  try { choice = localStorage.getItem(key) || choice; } catch { /* storage unavailable */ }
  if (!['light', 'dark', 'system'].includes(choice)) choice = 'system';
  const apply = () => {
    const dark = choice === 'system' ? media.matches : choice === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#141927' : '#e5ecff';
    for (const button of choices) button.setAttribute('aria-pressed', String(button.dataset.appearance === choice));
  };
  for (const button of choices) {
    button.addEventListener('click', () => {
      choice = button.dataset.appearance;
      try { localStorage.setItem(key, choice); } catch { /* keep the in-page preference */ }
      apply();
    });
  }
  media.addEventListener('change', apply);
  apply();
}

// Native modal dialogs keep focus and taps away from the underlying composer.
// Only one panel should be open, even when navigating from the options sheet.
export function setupPanels({ onOpen, onClose }) {
  const panels = document.querySelectorAll('dialog');
  const triggers = document.querySelectorAll('[data-panel]');
  function expanded(panel, value) {
    for (const trigger of triggers) {
      if (trigger.dataset.panel === panel.id) trigger.setAttribute('aria-expanded', String(value));
    }
  }
  function close() {
    for (const panel of panels) {
      if (panel.open) panel.close();
    }
  }
  function open(id) {
    const panel = document.getElementById(id);
    if (panel.open || document.getElementById('app-shell').hidden) return;
    close();
    onOpen(id);
    panel.showModal();
    expanded(panel, true);
    panel.scrollTop = 0;
  }
  for (const button of triggers) {
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', button.dataset.panel);
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => open(button.dataset.panel));
  }
  for (const panel of panels) {
    panel.addEventListener('close', () => {
      if (panel.open) return;
      expanded(panel, false);
      onClose(panel.id);
    });
    panel.querySelector('[data-close]').addEventListener('click', () => panel.close());
    panel.addEventListener('click', (event) => {
      if (event.target !== panel) return;
      const rect = panel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
    });
  }
  return { open, close };
}

export function setupDrawerSwipe(drawer, open) {
  let start;
  document.addEventListener('touchstart', (event) => {
    start = null;
    if (event.touches.length !== 1 || event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    const touch = event.touches[0];
    const opening = !drawer.open;
    if (opening) {
      if (touch.clientX > 32 || document.querySelector('dialog[open]')) return;
      const region = event.target.closest?.('#conversation-messages :is(pre, .md-scroll)');
      if (region && region.scrollWidth > region.clientWidth) return;
    }
    start = { x: touch.clientX, y: touch.clientY, opening };
  }, { passive: true });
  document.addEventListener('touchcancel', () => { start = null; }, { passive: true });
  document.addEventListener('touchend', (event) => {
    const origin = start;
    start = null;
    if (!origin || event.touches.length || origin.opening === drawer.open) return;
    const touch = event.changedTouches[0];
    const distance = (touch.clientX - origin.x) * (origin.opening ? 1 : -1);
    if (distance < 64 || distance < Math.abs(touch.clientY - origin.y) * 2) return;
    if (origin.opening) open(drawer.id);
    else drawer.close();
  }, { passive: true });
}

export function setupViewport() {
  const viewport = window.visualViewport;
  const resize = () => {
    const root = document.documentElement;
    const unzoomed = viewport?.scale === 1;
    const height = unzoomed ? viewport.height : window.innerHeight;
    root.toggleAttribute('data-compact', height <= 480);
    if (unzoomed) {
      root.style.setProperty('--visible-height', `${height}px`);
      root.style.setProperty('--viewport-top', `${viewport.offsetTop || 0}px`);
    } else {
      root.style.removeProperty('--visible-height');
      root.style.removeProperty('--viewport-top');
    }
  };
  resize();
  window.addEventListener('pageshow', resize);
  window.addEventListener('resize', resize, { passive: true });
  viewport?.addEventListener('resize', resize, { passive: true });
  viewport?.addEventListener('scroll', resize, { passive: true });
}
