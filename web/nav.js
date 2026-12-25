// The links between Loupe's pages, drawn the same way in every page's header. The page it runs on is marked
// instead of linked. Each other link reopens its page at the address it was last left at in this tab, so the
// reader comes back to the same record and filters. A different collection starts every page fresh.
(() => {
  // Only pages backed by the open collection follow a pinned snapshot. Catalog and
  // run links still open their own data, and an explicit dataset open leaves the pin.
  const pin = new URLSearchParams(location.search).get('pin');
  window.loupePath = path => {
    if (pin === null) return path;
    const url = new URL(path, location.href);
    if (url.origin !== location.origin) return path;
    url.searchParams.set('pin', pin);
    return url.pathname + url.search + url.hash;
  };
  const PAGES = [
    {page: 'oversight', path: '/oversight/overview', name: 'Oversight', title: 'Inspect a red-team and blue-team run stage by stage'},
    {page: 'prompts', path: '/prompts', name: 'Prompt versions', title: 'Explore GEPA runs and compare prompt revisions'},
    {page: 'catalog', path: '/catalog', name: 'Datasets', title: 'Every dataset in the catalog, with where it lives and how it was made'},
    {page: 'reader', path: '/', name: 'Trajectories', title: 'Read the records one at a time, with search, filters, and your review'},
    {page: 'experiment', path: '/experiment', name: 'Outcome comparison', title: 'Compare group outcomes and inspect the attempts behind each result'},
    {page: 'breakdown', path: '/breakdown', name: 'Breakdown', title: 'Counts of records by any field, within the judge’s errors or a label, split by a second field'},
    {page: 'covariates', path: '/covariates', name: 'Covariates', title: 'How labels and judge verdicts move with message count, length, and other numeric fields'},
    {page: 'brief', path: '/brief', name: 'Brief', title: 'A written summary of this collection, with each citation and quotation checked against the records'},
  ];
  const KEY = 'loupe.views' + (pin ? '.' + pin : '');
  const scoped = ['reader', 'breakdown', 'covariates', 'experiment', 'brief'];
  const nav = /** @type {HTMLElement} */ (document.currentScript.previousElementSibling);
  const current = nav.dataset.page;
  // A pin is short-lived. Only this browser can supply the saved selection
  // behind an expired pin. Keep the page, query and message on replacement.
  let recovering = false;
  window.recoverInvestigation = async () => {
    if (!pin || recovering) return;
    recovering = true;
    try {
      const link = JSON.parse(localStorage.getItem('loupe.pin.' + pin) || 'null');
      if (!link) return;
      const item = JSON.parse(localStorage.getItem('loupe.investigation.' + link.id) || 'null');
      if (!item?.binding || item.id !== link.id) return;
      const response = await fetch('/api/views', {method:'POST', headers:{'Content-Type':'application/json','X-Loupe-Open':'1'},
        body:JSON.stringify({action:'recover', recent:link.recent, binding:item.binding, revision:item.revision,
          investigation:item.id, name:item.name, ids:item.ids})});
      if (!response.ok) return;
      const {view} = await response.json(), url = new URL(location.href);
      localStorage.setItem('loupe.pin.' + view, JSON.stringify(link));
      url.searchParams.set('pin', view);
      location.replace(url);
    } catch { /* Keep the expiry message and manual recovery link. */ }
    finally { recovering = false; }
  };
  if (current === 'expired') {
    window.recoverInvestigation();
    return;
  }
  let collection;
  let displayedCollection;
  let readerJudge;
  let experiment = false;

  // {collection, views}: for one collection, the query and fragment each page was left at.
  function kept() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY));
      if (saved && typeof saved.views === 'object' && saved.views) return saved;
    } catch {
      // Without storage every link opens its page fresh.
    }
    return {collection: undefined, views: {}};
  }

  const links = {};
  for (const {page, path, name, title} of PAGES) {
    const link = links[page] = document.createElement('a');
    link.textContent = name;
    link.title = title;
    if (page === current) link.setAttribute('aria-current', 'page');
    else link.href = path;
    nav.append(link);
  }
  // Only a server started with a catalog has the page, so its link waits for the server to say so.
  if (current !== 'experiment') links.experiment.remove();
  links.catalog.id = 'catalog-link';
  links.catalog.hidden = current !== 'catalog';
  links.breakdown.id = 'breakdown-link';
  links.covariates.id = 'covariates-link';

  // Points each other link at the view kept for its page, or at the page fresh when none is kept.
  function reopen() {
    const saved = kept();
    const views = saved.collection === collection ? saved.views : {};
    for (const {page, path} of PAGES) {
      if (page === current) continue;
      const view = views[page];
      const savedPath = typeof view === 'string' && /^[?#]/.test(view) ? path + view : path;
      const href = scoped.includes(page) ? window.loupePath(savedPath) : savedPath;
      if (page === 'prompts' && current === 'oversight') {
        const work = new URLSearchParams(location.search).get('work');
        links[page].href = work ? path + '?' + new URLSearchParams({work}) : path;
        continue;
      }
      const settings = readerJudge?.[page];
      if (!settings) {
        links[page].href = page === 'reader' && experiment && href === '/' ? '/?reader=1' : href;
        continue;
      }
      // Keep the saved view's other filters and apply the reader's judge settings, including defaults.
      const target = new URL(href, location.origin);
      const judgeParams = page === 'breakdown' ? ['judge', 'jt', 'jp'] : ['judge', 'outcome', 'positive'];
      for (const name of judgeParams) target.searchParams.delete(name);
      for (const [name, value] of settings) target.searchParams.set(name, value);
      links[page].href = target.pathname + target.search + target.hash;
    }
  }

  if (pin !== null && ['experiment', 'covariates'].includes(current)) {
    document.addEventListener('DOMContentLoaded', () => {
      for (const form of document.forms) form.append(Object.assign(document.createElement('input'), {type:'hidden', name:'pin', value:pin}));
      for (const link of document.querySelectorAll('main a[href]')) link.setAttribute('href', window.loupePath(link.getAttribute('href')));
    });
  }
  reopen();
  nav.addEventListener('work-change', reopen);
  nav.addEventListener('reader-judge', event => {
    readerJudge = /** @type {CustomEvent} */ (event).detail;
    reopen();
  });

  function applyMeta(meta) {
    if (current !== 'experiment') {
      if (meta.experiment) links.reader.after(links.experiment);
      else links.experiment.remove();
    }
    links.catalog.hidden = !meta.catalog && current !== 'catalog';
    experiment = Boolean(meta.experiment);
    if (meta.scope && current !== 'reader' && scoped.includes(current)) {
      let bar = document.getElementById('pinned-scope');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'pinned-scope';
        bar.className = 'investigation-bar';
        nav.closest('header').after(bar);
      }
      const back = document.createElement('a');
      back.href = window.loupePath('/');
      back.textContent = 'Manage in Trajectories';
      let blind = false;
      try { blind = localStorage.getItem('loupe-hide-labels') === 'true'; } catch { /* Storage unavailable. */ }
      bar.replaceChildren(blind ? 'Pinned dataset' : (meta.scope.name || 'Pinned dataset') + ' · ' +
        meta.total.toLocaleString() + ' of ' + meta.scope.whole_total.toLocaleString() + ' records', back);
    }
    collection = meta.collection_id;
    displayedCollection ??= collection;
    reopen();
  }

  if (current === 'reader') {
    // Use the collection the Reader actually loaded, including while it waits to save reviews.
    nav.addEventListener('reader-collection', event => applyMeta(/** @type {CustomEvent} */ (event).detail));
    window.addEventListener('pageshow', event => { if (event.persisted) reopen(); });
  } else {
    let request = 0;
    async function refresh() {
      const version = ++request;
      try {
        const response = await fetch(window.loupePath('/api/meta'));
        if (response.status === 410) return window.recoverInvestigation();
        if (!response.ok) return;
        const meta = await response.json();
        if (version !== request) return;
        applyMeta(meta);
      } catch {
        // Keep the current links until metadata is available again.
      }
    }
    refresh();
    if ('BroadcastChannel' in window) {
      new BroadcastChannel('loupe-dataset').addEventListener('message', refresh);
    }
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  }

  window.addEventListener('pagehide', () => {
    if (collection === undefined || displayedCollection !== collection) return;
    const saved = kept();
    const views = saved.collection === collection ? saved.views : {};
    views[current] = location.search + location.hash;
    try {
      sessionStorage.setItem(KEY, JSON.stringify({collection, views}));
    } catch {
      // The next page opens fresh.
    }
  });
})();

// When one of the page's modules fails to load, the page would stay on its loading message without saying why.
// The usual cause is a server that was started before the Loupe checkout was updated: it reads each page from
// disk, but serves only the modules it knew about when it started, so a module added since gets a 404. This note
// says so, and offers Update Loupe, which restarts the background service on the checkout's code.
(() => {
  let note;

  function show() {
    if (note) return;
    note = document.createElement('div');
    note.className = 'load-failure';
    note.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = 'Part of this page did not load, so it cannot finish loading. This usually means Loupe was '
      + 'updated while its server was running, and the server does not know about the new files yet.';
    const action = document.createElement('p');
    action.textContent = 'Restart Loupe’s server, then reload this page. For the background service, run '
      + '.venv/bin/python service.py install in the Loupe folder.';
    note.append(text, action);
    document.body.prepend(note);
    offerUpdate(action);
  }

  async function offerUpdate(action) {
    try {
      const response = await fetch(window.loupePath('/api/meta'));
      if (!response.ok || !(await response.json()).can_update) return;
    } catch {
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Update Loupe';
    action.replaceChildren('Update Loupe restarts the server on the current code and reloads this page. ', button);
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Restarting Loupe…';
      try {
        const response = await fetch('/api/update', {method: 'POST', headers: {'X-Loupe-Open': '1'}});
        const result = await response.json();
        if (!response.ok) throw Error(result.error || 'Loupe could not finish the update. Try again.');
        if (!result.updated) {
          action.replaceChildren('Loupe’s server is already running the current code. Reload the page to try again.');
          return;
        }
        await restarted(result.instance);
        location.reload();
      } catch (error) {
        button.disabled = false;
        button.textContent = 'Update Loupe';
        action.replaceChildren(error.message + ' ', button);
      }
    });
  }

  // Waits until a server other than the one that accepted the update answers.
  async function restarted(instance) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 700));
      try {
        const response = await fetch('/api/update', {signal: AbortSignal.timeout(2500)});
        const server = await response.json();
        if (server.instance && server.instance !== instance) return;
      } catch {
        // The old server may have stopped before the new one is ready.
      }
    }
    throw Error('Loupe is taking longer to restart. Reload the page in a moment.');
  }

  // A module script that fails to load, or that imports one that fails, fires an error event on its element.
  // The event does not bubble, so it is caught on the way down.
  window.addEventListener('error', event => {
    const target = event.target;
    if (target instanceof HTMLScriptElement && target.type === 'module') show();
  }, true);
  // A module that a page imports later, on demand, rejects its import instead. Browsers word the message differently.
  window.addEventListener('unhandledrejection', event => {
    const message = String(event.reason?.message ?? '');
    if (/dynamically imported module|importing a module script failed/i.test(message)) show();
  });
})();
