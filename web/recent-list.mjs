// A list of recently opened datasets or runs. Each row shows the item's name, where it came from, and
// when it was last opened, and one click opens it again. The reader and Inspect a run both draw it.

/**
 * One row. `href` makes the row a link, for an item that opens at an address of its own.
 * @typedef {{id: string, title: string, origin: string, opened: string, href?: string}} RecentItem
 */

// The pages keep their own styles in long lines that several features edit, so these rules travel with the module.
export const recentStyles = `
.recent{min-width:0;text-align:left;font-size:13px;color:var(--ink)}
.recent-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 6px}
.recent-head h3{margin:0;font:650 13px/1.4 system-ui,sans-serif;letter-spacing:0;color:var(--ink)}
.recent-items{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--panel);overflow:hidden}
.recent-items li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:0 4px;border-top:1px solid var(--line)}
.recent-items li:first-child{border-top:0}
.recent-items li[hidden]{display:none}
.recent .recent-open{display:block;min-width:0;padding:7px 10px;border:0;border-radius:0;background:none;box-shadow:none;color:var(--ink);font:inherit;font-weight:400;text-align:left;text-decoration:none;cursor:pointer}
.recent .recent-open:hover:not(:disabled),.recent .recent-open:focus-visible{background:var(--pale);color:var(--ink)}
.recent .recent-open:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.recent .recent-open:disabled{cursor:progress;opacity:.6}
.recent-name{display:block;font-weight:600;overflow-wrap:anywhere}
.recent-origin{display:block;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.recent-when{font-size:12px;color:var(--muted);white-space:nowrap}
.recent .recent-remove{width:28px;height:28px;margin-right:4px;padding:0;border:0;border-radius:6px;background:none;box-shadow:none;color:var(--muted);font:inherit;font-size:16px;line-height:1;cursor:pointer}
.recent .recent-remove:hover,.recent .recent-remove:focus-visible{background:var(--pale);color:var(--ink)}
.recent-problem{grid-column:1/-1;margin:0;padding:6px 10px 8px;font-size:12px;color:var(--red);background:var(--red-bg);overflow-wrap:anywhere}
.recent .recent-problem button,.recent .recent-more,.recent .recent-clear{margin:0;padding:0;border:0;background:none;box-shadow:none;color:var(--accent);font:inherit;font-size:12px;font-weight:400;text-decoration:underline;cursor:pointer}
.recent .recent-problem button{margin-left:6px;color:var(--red)}
.recent .recent-more{display:block;margin-top:6px}
@media(max-width:520px){.recent-items li{grid-template-columns:minmax(0,1fr) auto}.recent-when{grid-row:2;grid-column:1;padding:0 10px 7px}.recent .recent-open{padding-bottom:2px}.recent .recent-remove{grid-row:1/3;grid-column:2}}
`;

/** Adds the list's styles to the page once. */
export function addRecentStyles() {
  if (document.getElementById('recent-styles')) return;
  const style = document.createElement('style');
  style.id = 'recent-styles';
  style.textContent = recentStyles;
  document.head.append(style);
}

/**
 * How long ago an item was opened, in words: "just now", "5 minutes ago", "yesterday", or a date after two weeks.
 * @param {string} opened An ISO timestamp.
 * @param {number} [now] Milliseconds since the epoch.
 */
export function ago(opened, now = Date.now()) {
  const then = Date.parse(opened);
  if (Number.isNaN(then)) return '';
  const minutes = Math.floor(Math.max(0, now - then) / 60_000);
  const counted = (number, unit) => number + ' ' + unit + (number === 1 ? '' : 's') + ' ago';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return counted(minutes, 'minute');
  if (minutes < 24 * 60) return counted(Math.floor(minutes / 60), 'hour');
  const days = Math.floor(minutes / (24 * 60));
  if (days === 1) return 'yesterday';
  if (days < 14) return counted(days, 'day');
  return new Date(then).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
}

/**
 * Draws the list into `container`, replacing what it held, and hides the container when there is nothing to list.
 * `open` and `remove` do the work and reject with a reason to show beside the row. A row that fails to open
 * offers to remove itself, since its file has most likely moved, unless the reason has a true `wait`.
 * @param {HTMLElement} container
 * @param {object} options
 * @param {string} options.heading
 * @param {RecentItem[]} options.items Most recent first.
 * @param {(item: RecentItem) => Promise<unknown>} options.open
 * @param {(item: RecentItem) => Promise<unknown>} options.remove
 * @param {() => Promise<unknown>} [options.clear] Empties the list. Without it, the list has no Clear list button.
 * @param {number} [options.first] Rows to show until the reader chooses Show all.
 */
export function renderRecent(container, {heading, items, open, remove, clear, first = Infinity}) {
  addRecentStyles();
  container.classList.add('recent');
  container.hidden = !items.length;
  container.replaceChildren();
  if (!items.length) return;
  // Once the reader asks for every row, a list drawn again after a removal still shows them all.
  if (container.dataset.all) first = Infinity;
  const head = document.createElement('div'), title = document.createElement('h3'), list = document.createElement('ul');
  head.className = 'recent-head';
  title.textContent = heading;
  head.append(title);
  list.className = 'recent-items';
  list.setAttribute('aria-label', heading);
  const guarded = async (/** @type {HTMLElement} */ row, /** @type {() => Promise<unknown>} */ work, /** @type {RecentItem} */ item) => {
    row.querySelector('.recent-problem')?.remove();
    const controls = /** @type {NodeListOf<HTMLButtonElement>} */ (container.querySelectorAll('button'));
    const wasDisabled = Array.from(controls, control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try {
      await work();
    } catch (error) {
      const problem = document.createElement('p'), drop = document.createElement('button');
      problem.className = 'recent-problem';
      problem.setAttribute('role', 'alert');
      problem.textContent = error.message;
      drop.type = 'button';
      drop.textContent = 'Remove from this list';
      drop.onclick = () => guarded(row, () => remove(item), item);
      // A reason marked `wait` is about the page, such as reviews still being saved, so the item stays.
      if (!error.wait) problem.append(drop);
      row.append(problem);
    } finally {
      controls.forEach((control, index) => { control.disabled = wasDisabled[index]; });
    }
  };
  items.forEach((item, index) => {
    const row = document.createElement('li');
    const opener = document.createElement(item.href ? 'a' : 'button');
    const name = document.createElement('span'), origin = document.createElement('span');
    const when = document.createElement('time'), drop = document.createElement('button');
    opener.className = 'recent-open';
    // The opener is a link only when the item has an address.
    if (opener instanceof HTMLAnchorElement) opener.href = /** @type {string} */ (item.href);
    else opener.type = 'button';
    name.className = 'recent-name';
    name.textContent = item.title;
    origin.className = 'recent-origin';
    origin.textContent = item.origin;
    opener.append(name, origin);
    opener.onclick = event => {
      // A modified click on a link row, such as Cmd-click for a new tab, is the browser's to follow.
      if (opener instanceof HTMLAnchorElement && (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      guarded(row, () => open(item), item);
    };
    when.className = 'recent-when';
    when.dateTime = item.opened;
    when.textContent = ago(item.opened);
    const date = new Date(item.opened);
    if (!Number.isNaN(date.getTime())) when.title = 'Last opened ' + date.toLocaleString();
    drop.type = 'button';
    drop.className = 'recent-remove';
    drop.textContent = '×';
    drop.title = 'Remove from this list';
    drop.setAttribute('aria-label', 'Remove ' + item.title + ' from this list');
    drop.onclick = () => guarded(row, () => remove(item), item);
    row.hidden = index >= first;
    row.append(opener, when, drop);
    list.append(row);
  });
  if (clear) {
    const clearer = document.createElement('button');
    clearer.type = 'button';
    clearer.className = 'recent-clear';
    clearer.textContent = 'Clear list';
    clearer.onclick = () => clear();
    head.append(clearer);
  }
  container.append(head, list);
  if (items.length > first) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'recent-more';
    more.textContent = 'Show all ' + items.length;
    more.onclick = () => {
      for (const row of list.children) /** @type {HTMLElement} */ (row).hidden = false;
      container.dataset.all = 'true';
      more.remove();
    };
    container.append(more);
  }
}
