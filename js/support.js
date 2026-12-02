(function () {
  // The site-wide floating Ko-fi support button has been retired.
  // Keep the support-page footer control independent of that removed feature.
  const setupFooterCollapse = () => {
    const footer = document.querySelector('.support-site-footer');
    const toggle = document.getElementById('boztik-footer-toggle');
    const label = toggle && toggle.querySelector('.support-site-footer__toggle-label');

    if (!footer || !toggle) return;

    toggle.addEventListener('click', () => {
      const isExpanded = toggle.getAttribute('aria-expanded') === 'true';
      footer.classList.toggle('is-collapsed', isExpanded);
      toggle.setAttribute('aria-expanded', String(!isExpanded));

      if (label) {
        label.textContent = isExpanded ? 'Expand footer' : 'Collapse footer';
      }
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupFooterCollapse, { once: true });
  } else {
    setupFooterCollapse();
  }
})();
