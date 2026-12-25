// Apply the saved choice before the page paints. CSS follows the OS in System mode.
(() => {
  const key = 'loupe.theme';
  const root = document.documentElement;
  let preference;
  let picker;

  function apply(value) {
    const explicit = value === 'light' || value === 'dark';
    preference = explicit ? value : 'system';
    root.style.colorScheme = explicit ? value : 'light dark';
    if (picker) picker.value = preference;
  }

  function restore() {
    try {
      apply(localStorage.getItem(key));
    } catch {
      apply('system');
    }
  }

  restore();
  document.addEventListener('DOMContentLoaded', () => {
    const trigger = document.querySelector('#open-settings');
    if (!trigger) return;
    const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('#loupe-settings') || document.createElement('dialog'));
    dialog.id = 'loupe-settings';
    dialog.setAttribute('aria-labelledby', 'settings-title');
    dialog.insertAdjacentHTML('afterbegin', `
      <div class="settings-heading">
        <h2 id="settings-title">Settings</h2>
        <form method="dialog"><button>Close</button></form>
      </div>
      <label class="theme-picker">Theme
        <select id="color-theme">
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
    `);
    if (!dialog.isConnected) document.body.append(dialog);
    trigger.addEventListener('click', () => dialog.showModal());
    picker = dialog.querySelector('#color-theme');
    picker.value = preference;
    picker.addEventListener('change', () => {
      apply(picker.value);
      try {
        localStorage.setItem(key, picker.value);
      } catch {
        // The choice still works for this page when storage is unavailable.
      }
    });
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
})();
