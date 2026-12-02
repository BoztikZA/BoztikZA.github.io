/* Share controls for individual Boztik guide articles. */
(function () {
  'use strict';
  if (!document.body || !document.body.classList.contains('gd')) return;
  var meta = document.querySelector('.gd-meta');
  if (!meta) return;
  var button = meta.querySelector('[data-share-page]');
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'gd-share-button';
    button.setAttribute('data-share-page', '');
    button.textContent = 'Share this guide ↗';
    meta.appendChild(button);
  }
  var status = document.createElement('span');
  status.className = 'gd-share-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  button.insertAdjacentElement('afterend', status);
  button.addEventListener('click', async function () {
    var data = { title: document.title, text: 'I thought you might find this Boztik guide useful.', url: window.location.href };
    try {
      if (navigator.share) {
        await navigator.share(data);
        status.textContent = 'Thanks for sharing.';
      } else if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(data.url);
        status.textContent = 'Link copied. Share it anywhere.';
      } else {
        var field = document.createElement('textarea');
        field.value = data.url;
        field.setAttribute('readonly', '');
        field.style.position = 'absolute';
        field.style.left = '-9999px';
        document.body.appendChild(field);
        field.select();
        var copied = document.execCommand('copy');
        field.remove();
        status.textContent = copied ? 'Link copied. Share it anywhere.' : 'Copy the page address from your browser to share it.';
      }
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      status.textContent = 'You can share this guide using its browser address.';
    }
  });
})();