// Native page transitions keep normal links and browser history intact.
// Older browsers get a short exit/entry animation for ordinary internal clicks.
(() => {
  const root = document.documentElement;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (typeof PageSwapEvent === 'function' && typeof PageRevealEvent === 'function') return;

  const key = 'clubyclub_page_transition';
  let leaving = false;
  let exitAnimation;
  let resetTimer;
  try {
    const pending = JSON.parse(sessionStorage.getItem(key) || 'null');
    sessionStorage.removeItem(key);
    if (!reducedMotion.matches && pending?.url === location.href && Date.now() - pending.time < 10000) {
      root.classList.add('page-entering');
    }
  } catch { /* Navigation still works when storage is unavailable. */ }

  function reset() {
    leaving = false;
    exitAnimation?.cancel();
    clearTimeout(resetTimer);
    root.classList.remove('page-entering');
  }
  window.addEventListener('pageshow', (event) => { if (event.persisted) reset(); });
  document.addEventListener('animationend', (event) => {
    if (event.target === document.body) root.classList.remove('page-entering');
  });
  window.addEventListener('click', async (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || reducedMotion.matches) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href);
    const directory = new URL('.', location.href);
    if (url.origin !== location.origin || new URL('.', url).href !== directory.href) return;
    if (!['', 'index.html', 'app.html', 'privacy.html', 'terms.html'].includes(url.pathname.slice(directory.pathname.length))) return;
    if (url.pathname === location.pathname && url.search === location.search) return;
    if (!document.body.animate) return;

    event.preventDefault();
    if (leaving) return;
    leaving = true;
    exitAnimation = document.body.animate([
      { opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(-8px)' },
    ], { duration: 140, easing: 'ease-in', fill: 'forwards' });
    try { await exitAnimation.finished; } catch { return; }
    try { sessionStorage.setItem(key, JSON.stringify({ url: url.href, time: Date.now() })); } catch { /* Optional enhancement. */ }
    // Restore the page if a navigation fails or takes unusually long.
    resetTimer = setTimeout(reset, 1200);
    location.assign(url.href);
  });
})();
