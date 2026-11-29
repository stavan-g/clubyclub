// Runs in the head so the saved appearance is applied before page content paints.
(() => {
  const key = 'clubyclub_theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const valid = (value) => ['light', 'dark', 'system'].includes(value) ? value : 'system';
  let preference = 'system';
  try { preference = valid(localStorage.getItem(key)); } catch { /* Storage may be blocked. */ }
  function apply() {
    const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121a25' : '#f7f6f2');
    const control = document.querySelector('[data-theme-select]');
    if (control) control.value = preference;
  }
  apply();
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  window.addEventListener('storage', (event) => {
    if (event.key === key || event.key === null) { preference = valid(event.newValue); apply(); }
  });
  document.addEventListener('DOMContentLoaded', () => {
    const header = document.querySelector('.site-header');
    if (!header) return;
    const label = document.createElement('label');
    label.className = 'theme-control';
    label.append('Theme');
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Theme');
    select.setAttribute('data-theme-select', '');
    for (const value of ['system', 'light', 'dark']) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value[0].toUpperCase() + value.slice(1);
      select.append(option);
    }
    select.value = preference;
    select.addEventListener('change', () => {
      preference = valid(select.value);
      try { localStorage.setItem(key, preference); } catch { /* Still works for this page. */ }
      apply();
    });
    label.append(select);
    header.insertBefore(label, header.querySelector('[data-mobile-menu]'));
  });
})();
