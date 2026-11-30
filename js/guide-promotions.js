/* Boztik Guides: unobtrusive contextual discovery and PayPal tip prompt.
   Dependency-free. Runs only on the Guides hub and individual guide articles. */
(function () {
  'use strict';

  var body = document.body;
  if (!body || (!body.classList.contains('gh') && !body.classList.contains('gd'))) return;

  var DAY = 86400000;
  var SUPPORT_COOLDOWN = 7 * DAY;
  var PROMO_COOLDOWN = 3 * DAY;
  var supportUrl = 'https://paypal.me/angry5p1c3';
  var sessionShown = false;
  var engagedAt = Date.now();
  var engagementReady = false;
  var popup = null;
  var closeHandler = null;

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function write(key, value) {
    try { window.localStorage.setItem(key, String(value)); } catch (e) { /* storage may be unavailable */ }
  }
  function isDue(key, cooldown) {
    var last = Number(read(key) || 0);
    return !last || !isFinite(last) || Date.now() - last >= cooldown;
  }

  function promotionForPage() {
    var path = (window.location.pathname || '').toLowerCase();
    if (body.classList.contains('gh')) {
      var choices = [
        {
          type: 'promo',
          title: 'Make more with the tools you already use',
          message: 'Discover the free Boztik Creative Toolkit and explore practical tools for your creative workflow.',
          button: 'Explore Creative Toolkit',
          href: '/creative-toolkit.html',
          external: false
        },
        {
          type: 'promo',
          title: 'Turn curiosity into practical skills',
          message: 'Explore free, self-paced courses in AI, cybersecurity, productivity and more at Boztik Learning.',
          button: 'Explore free learning',
          href: '/learning/',
          external: false
        },
        {
          type: 'promo',
          title: 'Discover independent creators and useful apps',
          message: 'Meet interesting projects, creators and digital products featured by Boztik Spotlight.',
          button: 'Discover Spotlight',
          href: '/spotlight/',
          external: false
        }
      ];
      var index = Number(read('boztik_guides_promo_rotation') || 0);
      if (!isFinite(index) || index < 0) index = 0;
      write('boztik_guides_promo_rotation', (index + 1) % choices.length);
      return choices[index % choices.length];
    }

    if (path.indexOf('guide-logo-') !== -1) {
      return {
        type: 'promo',
        title: 'Build your brand with the right creative tools',
        message: 'Explore Boztik Creative Toolkit for practical tools that support everyday design and creative work.',
        button: 'Explore Creative Toolkit',
        href: '/creative-toolkit.html',
        external: false
      };
    }

    if (path.indexOf('guide-ai-vs-professional-editing') !== -1) {
      return {
        type: 'promo',
        title: 'Build your AI skills beyond photo editing',
        message: 'Explore practical, self-paced AI and productivity learning at Boztik Learning.',
        button: 'Explore free courses',
        href: '/learning/',
        external: false
      };
    }
    if (/guide-(photo-restoration|scanning-old-photos|faded-photo-colour-correction)/.test(path)) {
      return {
        type: 'promo',
        title: 'Need help with a photograph?',
        message: 'Explore Boztik’s professional photo restoration, colour correction and editing services.',
        button: 'Explore creative services',
        href: '/services.html',
        external: false
      };
    }
    if (/guide-(layers-and-masks|object-removal|overedited-look|natural-portrait-retouching|image-resolution-dpi|jpeg-png-tiff)/.test(path)) {
      return {
        type: 'promo',
        title: 'Take your creative workflow further',
        message: 'Discover the free Boztik Creative Toolkit, with practical tools for everyday creative work.',
        button: 'Explore Creative Toolkit',
        href: '/creative-toolkit.html',
        external: false
      };
    }
    return {
      type: 'promo',
      title: 'Discover more from Boztik',
      message: 'Explore practical tools, free learning and independent projects in the Boztik community.',
      button: 'Explore Boztik',
      href: '/spotlight/',
      external: false
    };
  }

  function chooseOffer() {
    var supportDue = isDue('boztik_guides_support_last_shown', SUPPORT_COOLDOWN);
    var promoDue = isDue('boztik_guides_promo_last_shown', PROMO_COOLDOWN);
    if (!supportDue && !promoDue) return null;
    if (supportDue && promoDue) {
      return read('boztik_guides_last_popup_type') === 'support' ? promotionForPage() : {
        type: 'support',
        title: 'Enjoying these free guides?',
        message: 'If this guide has been useful, an optional one-tap PayPal tip helps support the time and work behind Boztik’s free resources.',
        button: 'Tip Boztik via PayPal',
        href: supportUrl,
        external: true
      };
    }
    if (supportDue) {
      return {
        type: 'support',
        title: 'Enjoying these free guides?',
        message: 'If this guide has been useful, an optional one-tap PayPal tip helps support the time and work behind Boztik’s free resources.',
        button: 'Tip Boztik via PayPal',
        href: supportUrl,
        external: true
      };
    }
    return promotionForPage();
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function adIsVisible() {
    var ads = document.querySelectorAll('.adsense-section');
    for (var i = 0; i < ads.length; i += 1) {
      var rect = ads[i].getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) return true;
    }
    return false;
  }

  function closePopup() {
    if (!popup) return;
    popup.classList.remove('is-visible');
    if (closeHandler) document.removeEventListener('keydown', closeHandler);
    window.setTimeout(function () {
      if (popup && popup.parentNode) popup.parentNode.removeChild(popup);
      popup = null;
    }, 180);
  }

  function showPopup() {
    if (sessionShown || document.visibilityState === 'hidden' || adIsVisible()) return;
    if (document.querySelector('.navbar.is-menu-open')) return;

    var offer = chooseOffer();
    if (!offer) return;

    sessionShown = true;
    try { window.sessionStorage.setItem('boztik_guides_popup_seen', '1'); } catch (e) { /* ignore */ }
    var now = Date.now();
    if (offer.type === 'support') write('boztik_guides_support_last_shown', now);
    else write('boztik_guides_promo_last_shown', now);
    write('boztik_guides_last_popup_type', offer.type);

    popup = element('aside', 'guide-promo guide-promo--' + offer.type);
    popup.setAttribute('role', 'region');
    popup.setAttribute('aria-label', offer.type === 'support' ? 'Optional Boztik support' : 'Explore more from Boztik');

    var top = element('div', 'guide-promo__top');
    top.appendChild(element('span', 'guide-promo__eyebrow', offer.type === 'support' ? 'OPTIONAL SUPPORT' : 'FROM BOZTIK'));
    var close = element('button', 'guide-promo__close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss this message');
    close.addEventListener('click', closePopup);
    top.appendChild(close);

    var heading = element('h2', 'guide-promo__title', offer.title);
    var message = element('p', 'guide-promo__message', offer.message);
    var action = element('a', 'guide-promo__action', offer.button);
    action.href = offer.href;
    if (offer.external) {
      action.target = '_blank';
      action.rel = 'noopener noreferrer';
      action.setAttribute('aria-label', 'Tip Boztik using PayPal (opens PayPal in a new tab)');
    }
    var foot = element('span', 'guide-promo__foot', offer.type === 'support' ? 'Secure checkout opens directly on PayPal. Completely optional.' : 'A useful next step, whenever you are ready.');

    popup.appendChild(top);
    popup.appendChild(heading);
    popup.appendChild(message);
    popup.appendChild(action);
    popup.appendChild(foot);
    document.body.appendChild(popup);
    window.requestAnimationFrame(function () {
      if (popup) popup.classList.add('is-visible');
    });

    closeHandler = function (event) {
      if (event.key === 'Escape') closePopup();
    };
    document.addEventListener('keydown', closeHandler);
  }

  try {
    if (window.sessionStorage.getItem('boztik_guides_popup_seen') === '1') return;
  } catch (e) { /* continue with in-memory protection */ }

  function tryShow() {
    if (sessionShown || !engagementReady) return;
    showPopup();
  }

  window.setTimeout(function () {
    engagementReady = true;
    if (window.scrollY > 140) tryShow();
  }, 45000);

  window.addEventListener('scroll', function () {
    if (!engagementReady && Date.now() - engagedAt >= 45000) engagementReady = true;
    if (engagementReady && window.scrollY > 140) tryShow();
  }, { passive: true });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') tryShow();
  });
})();