// Reports what happens in the page to the server's event log (python server.py --log FILE).
// The server sees requests but not saved reviews, bookmarks, browser-side filters, or script errors.
// Each page loads this as an ordinary script ahead of its own, so that it is already
// listening when that script starts: a module would run too late to hear a startup failure.
(() => {
  // The server's first reply says whether it keeps a log; when it keeps none, nothing more is sent.
  let enabled = true, seq = 0;
  // Tells one tab's reports from another's, and one load of a page from the next.
  const load = Math.random().toString(36).slice(2, 8);
  window.logEvent = (name, detail = {}) => {
    if (!enabled) return;
    // seq orders the reports of one load, since requests can arrive out of order.
    fetch('/api/event', {
      method: 'POST', keepalive: true, headers: {'Content-Type': 'application/json', 'X-Loupe-Open': '1'},
      body: JSON.stringify({name, page: location.pathname, load, seq: ++seq, ...detail}),
    }).then(response => response.json()).then(result => { if (result.logged === false) enabled = false; }).catch(() => {});
  };
  window.addEventListener('error', event => window.logEvent('script_error', {
    message: event.message, source: event.filename + ':' + event.lineno + ':' + event.colno, stack: event.error?.stack,
  }));
  window.addEventListener('unhandledrejection', event => window.logEvent('script_error', {
    message: String(event.reason?.message ?? event.reason), stack: event.reason?.stack,
  }));
})();
