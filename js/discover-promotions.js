/* Boztik Discover: contextual support and product discovery prompts.
   Separate cadence from Guides; one unobtrusive prompt per browser session. */
(function () {
  'use strict';

  var body = document.body;
  if (!body || !body.classList.contains('dc-page')) return;

  var DAY = 86400000;
  var SUPPORT_COOLDOWN = 7 * DAY;
  var PROMO_COOLDOWN = 3 * DAY;
  var SESSION_KEY = 'boztik_discover_popup_seen';
  var popup = null;
  var shown = false;
  var engagedAt = Date.now();
  var engagementReady = false;
  var closeHandler = null;

  var promotions = [
    {
      title: 'Meet the creators behind the projects',
      message: 'Discover independent creators, useful apps and interesting digital projects selected for the Boztik Spotlight.',
      button: 'Explore Spotlight',
      href: '/spotlight/'
    },
    {
      title: 'Turn useful discoveries into practical skills',
      message: 'Explore free, self-paced courses covering AI, cybersecurity, productivity and more in the Boztik Learning Hub.',
      button: 'Explore Learning Hub',
      href: '/learning/'
    },
    {
      title: 'Make more of your creative workflow',
      message: 'The free Boztik Creative Toolkit brings image inspection, colour tools and browser-based creative studios together.',
      button: 'Explore Creative Toolkit',
      href: '/creative-toolkit.html'
    }
  ];

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function write(key, value) {
    try { window.localStorage.setItem(key, String(value)); } catch (e) { /* storage may be unavailable */ }
  }
  function due(key, cooldown) {
    var last = Number(read(key) || 0);
    return !last || !isFinite(last) || Date.now() - last >= cooldown;
  }
  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function adIsVisible() {
    var ads = document.querySelectorAll('.adsense-section, ins.adsbygoogle, [data-ad-slot]');
    for (var i = 0; i < ads.length; i += 1) {
      var rect = ads[i].getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight) return true;
    }
    return false;
  }
  function chooseOffer() {
    // Support always takes priority whenever its own seven-day window is due.
    if (due('boztik_discover_support_last_shown', SUPPORT_COOLDOWN)) {
      return {
        type: 'support',
        eyebrow: 'SUPPORT INDEPENDENT WORK',
        title: 'Did Discover save you money or help you find something useful?',
        message: 'If these deals helped you save, or one of our technology articles was useful, your optional support is genuinely appreciated. It helps keep Boztik Discover researched, maintained and free to use.',
        button: 'Support Boztik',
        href: '/support.html',
        foot: 'No pressure. Visit the Support page to see the available ways to help.'
      };
    }
    if (!due('boztik_discover_promo_last_shown', PROMO_COOLDOWN)) return null;
    var index = Number(read('boztik_discover_promo_rotation') || 0);
    if (!isFinite(index) || index < 0) index = 0;
    write('boztik_discover_promo_rotation', (index + 1) % promotions.length);
    var promo = promotions[index % promotions.length];
    return {
      type: 'promo',
      eyebrow: 'MORE FROM BOZTIK',
      title: promo.title,
      message: promo.message,
      button: promo.button,
      href: promo.href,
      foot: 'Explore another part of Boztik, whenever you are ready.'
    };
  }
  function closePopup() {
    if (!popup) return;
    popup.classList.remove('is-visible');
    if (closeHandler) document.removeEventListener('keydown', closeHandler);
    var oldPopup = popup;
    popup = null;
    window.setTimeout(function () {
      if (oldPopup.parentNode) oldPopup.parentNode.removeChild(oldPopup);
    }, 220);
  }
  function showPopup() {
    if (shown || document.visibilityState === 'hidden' || adIsVisible()) return;
    if (document.querySelector('.navbar.is-menu-open')) return;
    var offer = chooseOffer();
    if (!offer) return;

    shown = true;
    try { window.sessionStorage.setItem(SESSION_KEY, '1'); } catch (e) { /* in-memory guard remains */ }
    var timestamp = Date.now();
    if (offer.type === 'support') write('boztik_discover_support_last_shown', timestamp);
    else write('boztik_discover_promo_last_shown', timestamp);

    popup = element('aside', 'guide-promo guide-promo--' + offer.type + ' dc-promo');
    popup.setAttribute('role', 'region');
    popup.setAttribute('aria-label', offer.type === 'support' ? 'Support Boztik Discover' : 'Explore more from Boztik');

    var top = element('div', 'guide-promo__top');
    top.appendChild(element('span', 'guide-promo__eyebrow', offer.eyebrow));
    var close = element('button', 'guide-promo__close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss this message');
    close.addEventListener('click', closePopup);
    top.appendChild(close);

    var heading = element('h2', 'guide-promo__title', offer.title);
    var message = element('p', 'guide-promo__message', offer.message);
    var action = element('a', 'guide-promo__action', offer.button);
    action.href = offer.href;
    var foot = element('span', 'guide-promo__foot', offer.foot);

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
    if (window.sessionStorage.getItem(SESSION_KEY) === '1') return;
  } catch (e) { /* continue with in-memory protection */ }

  function tryShow() {
    if (shown || !engagementReady) return;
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