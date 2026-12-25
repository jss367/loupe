const button = document.querySelector('.terminal button');
const code = document.querySelector('.terminal code');
if (navigator.clipboard?.writeText) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      window.getSelection().selectAllChildren(code);
      button.textContent = 'Selected for copying';
    }
    setTimeout(() => { button.textContent = 'Copy commands'; }, 2500);
  });
}

// The lens follows the pointer over the full-resolution screenshot.
const lens = document.querySelector('#lens');
const shot = lens.parentElement;
function magnify(x, y) {
  const zoom = 2.5;
  // Keep the handle inside the viewport while magnifying the edge pixels.
  const radius = lens.offsetWidth / 2;
  lens.style.left = Math.min(x, shot.clientWidth - radius * 1.4) + 'px';
  lens.style.top = Math.min(y, shot.clientHeight - radius) + 'px';
  lens.style.backgroundSize = shot.clientWidth * zoom + 'px auto';
  lens.style.backgroundPosition = `calc(50% + ${(shot.clientWidth / 2 - x) * zoom}px) calc(50% + ${(shot.clientHeight / 2 - y) * zoom}px)`;
}
function focusResult() {
  magnify(shot.clientWidth * 0.347, shot.clientHeight * 0.789);
}
new ResizeObserver(focusResult).observe(shot);
shot.addEventListener('pointermove', event => {
  const bounds = shot.getBoundingClientRect();
  magnify(event.clientX - bounds.left, event.clientY - bounds.top);
});
shot.addEventListener('pointerleave', focusResult);
lens.hidden = false;
