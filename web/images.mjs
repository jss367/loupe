// Shared by the reader and offline HTML exports. External images are fetched
// only after a click, without credentials, and kept in this page's memory.
const loadedImages = new Map();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const MAX_BYTES = 20 * 1024 * 1024;
const embedded = src => typeof src === 'string' && src.length <= Math.ceil(MAX_BYTES / 3) * 4 + 40 &&
  /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src);
function external(src) {
  // eslint-disable-next-line no-control-regex -- Control characters are what this check rejects.
  if (typeof src !== 'string' || /[\s\\\x00-\x1f\x7f]/.test(src)) return null;
  try {
    const url = new URL(src);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function imageMarkup(part, {offline = false} = {}) {
  const src = loadedImages.get(part.src) || part.src, alt = part.alt || 'Conversation image';
  const caption = '<figcaption>' + esc(alt) + '</figcaption>';
  if (embedded(src)) return '<figure class="conversation-image">' + caption +
    '<button type="button" class="image-open" aria-label="Enlarge image"><img src="' + esc(src) +
    '" alt="' + esc(alt) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>' +
    '<p class="image-status" role="status">Select the image to enlarge it.</p></figure>';
  const url = external(src);
  const note = part.error || (url ? offline ? 'External image was not embedded in this export.' : 'External image has not been loaded.' : 'Image source is unavailable. See Raw JSON.');
  return '<figure class="conversation-image">' + caption + '<p class="image-status" role="status">' + esc(note) + '</p>' +
    (url ? '<p class="image-origin">' + esc(url.origin) + '</p>' : '') +
    (url && !offline && !part.error ? '<button type="button" class="image-load" data-image-url="' + esc(src) + '" data-image-alt="' + esc(alt) + '">Load external image</button>' : '') + '</figure>';
}

// Self-contained so exports can embed this controller without dependencies.
// onLoaded hears each image url and the data URL its bytes were loaded into.
/** @param {ParentNode} root @param {(url: string, src: string) => void} [onLoaded] */
export function imageController(root, onLoaded = () => {}) {
  function showError(figure, text) {
    figure.querySelector('.image-status').textContent = text;
    const button = figure.querySelector('.image-open');
    if (button) button.hidden = true;
  }
  function wireImage(figure) {
    const button = figure.querySelector('.image-open'), img = button?.querySelector('img');
    if (!img || img.dataset.wired) return;
    img.dataset.wired = 'true';
    img.onerror = () => showError(figure, 'Image could not be decoded. Original data is in Raw JSON.');
    if (img.complete && img.naturalWidth === 0) img.onerror();
    button.onclick = () => {
      const dialog = document.createElement('dialog'), toolbar = document.createElement('div');
      dialog.className = 'image-dialog';
      dialog.setAttribute('aria-label', 'Enlarged image');
      toolbar.className = 'image-dialog-toolbar';
      const close = document.createElement('button'), size = document.createElement('button'), label = document.createElement('span');
      close.type = size.type = 'button';
      close.textContent = 'Close image';
      size.textContent = 'Actual size';
      label.textContent = img.alt;
      toolbar.append(label, size, close);
      const scroll = document.createElement('div'), full = document.createElement('img');
      scroll.className = 'image-dialog-scroll';
      full.src = img.src;
      full.alt = img.alt;
      scroll.append(full);
      dialog.append(toolbar, scroll);
      document.body.append(dialog);
      close.onclick = () => dialog.close();
      size.onclick = () => {
        const actual = scroll.classList.toggle('actual-size');
        size.textContent = actual ? 'Fit image' : 'Actual size';
      };
      dialog.onclose = () => { dialog.remove(); button.focus(); };
      dialog.showModal();
      close.focus();
    };
  }
  root.querySelectorAll('.conversation-image').forEach(wireImage);
  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (root.querySelectorAll('.image-load'))) {
    button.onclick = async () => {
      const figure = button.closest('.conversation-image'), status = figure.querySelector('.image-status');
      const limit = 20 * 1024 * 1024, controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      button.disabled = true;
      status.textContent = 'Loading external image…';
      try {
        const url = new URL(button.dataset.imageUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Unsupported image URL.');
        const response = await fetch(url.href, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal});
        if (!response.ok) throw Error('Image request failed (' + response.status + ').');
        const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) throw Error('The URL must return a PNG, JPEG, GIF, or WebP image.');
        if (Number(response.headers.get('Content-Length')) > limit) throw Error('Image exceeds the 20 MiB display limit.');
        const reader = response.body.getReader(), chunks = [];
        let bytes = 0;
        while (true) {
          const {done, value} = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > limit) { await reader.cancel(); throw Error('Image exceeds the 20 MiB display limit.'); }
          chunks.push(value);
        }
        const src = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(new Blob(chunks, {type}));
        });
        const img = document.createElement('img');
        img.src = src;
        img.alt = button.dataset.imageAlt;
        await img.decode();
        onLoaded(button.dataset.imageUrl, src);
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'image-open';
        open.setAttribute('aria-label', 'Enlarge image');
        open.append(img);
        button.replaceWith(open);
        status.textContent = 'Loaded for this page. Select the image to enlarge it.';
        wireImage(figure);
      } catch (error) {
        status.textContent = error.name === 'AbortError' ? 'Image loading timed out.' :
          'Could not load image. ' + (error.message || 'The server may not allow cross-origin access.');
        button.disabled = false;
      } finally { clearTimeout(timer); controller.abort(); }
    };
  }
}

export const activateImages = root => imageController(root, (url, src) => loadedImages.set(url, src));

export const imageStyles = `
.conversation-image{margin:14px 0;padding:12px;border:1px solid var(--line,#d9dfec);border-radius:8px;min-width:0}
.conversation-image figcaption{font-size:13px;font-weight:600;margin-bottom:8px;overflow-wrap:anywhere}
.image-open{display:block;max-width:100%;padding:0;border:0;background:transparent;cursor:zoom-in}
.image-open img{display:block;max-width:100%;max-height:480px;object-fit:contain;height:auto}
.image-status,.image-origin{font-size:12px;margin:8px 0 0;overflow-wrap:anywhere}
.image-load{margin-top:10px}.image-open[hidden]{display:none}
.image-dialog{width:95vw;max-width:1600px;max-height:95vh;padding:16px;border:1px solid #d9dfec;border-radius:10px;background:#f7f8fc;color:#19213b}
.image-dialog::backdrop{background:#0009}.image-dialog-toolbar{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.image-dialog-toolbar span{flex:1;min-width:0;overflow-wrap:anywhere}.image-dialog button{font:inherit;padding:8px;cursor:pointer}
.image-dialog-scroll{overflow:auto;max-height:78vh}.image-dialog-scroll img{display:block;max-width:100%;max-height:78vh;object-fit:contain;margin:auto}
.image-dialog-scroll.actual-size img{max-width:none;max-height:none;margin:0}
@media(max-width:600px){.image-dialog-toolbar{flex-wrap:wrap}.image-dialog-toolbar span{flex-basis:100%}}
@media print{.image-status,.image-load{display:none}.image-open img{max-height:none}}
`;
