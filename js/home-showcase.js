/** Homepage showcase: two slides, manual tabs, swipe, and optional rotation that yields to the visitor.
 *  Rotation is off for reduced motion, pauses on hover / focus / hidden tab, and stops for good once
 *  the visitor picks a slide or presses Pause. */
(function () {
  "use strict";
  var root = document.querySelector("[data-showcase]");
  if (!root) return;
  var slides = root.querySelectorAll(".showcase__slide"), tabs = root.querySelectorAll("[data-slide]");
  var controls = root.querySelector("[data-showcase-controls]"), pause = root.querySelector("[data-showcase-pause]");
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var DELAY = 9000, index = 0, timer = 0, stopped = reduced.matches, hover = false, focus = false, offscreen = false, startX = null;

  function show(next) {
    index = (next + slides.length) % slides.length;
    slides.forEach(function (s, i) { var on = i === index; s.classList.toggle("is-active", on); s.inert = !on; s.setAttribute("aria-hidden", String(!on)); });
    tabs.forEach(function (t, i) { t.setAttribute("aria-current", String(i === index)); });
  }
  function schedule() {
    clearTimeout(timer);
    var playing = !stopped && !hover && !focus && !offscreen && !document.hidden;
    root.classList.remove("is-playing");
    if (!playing) return;
    void root.offsetWidth; // restart the progress bar together with the timer
    root.classList.add("is-playing");
    timer = setTimeout(function () { show(index + 1); schedule(); }, DELAY);
  }
  function stop() { stopped = true; pause.textContent = "Play"; schedule(); }
  function choose(i) { show(i); stop(); }

  root.style.setProperty("--showcase-ms", DELAY + "ms");
  root.classList.add("is-ready");
  controls.hidden = false;
  pause.hidden = reduced.matches;
  show(0);
  tabs.forEach(function (t, i) { t.addEventListener("click", function () { choose(i); }); });
  pause.addEventListener("click", function () { stopped = !stopped; pause.textContent = stopped ? "Play" : "Pause"; if (!stopped) focus = hover = false; schedule(); });
  root.addEventListener("pointerenter", function (e) { if (e.pointerType === "mouse") { hover = true; schedule(); } });
  root.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") { hover = false; schedule(); } });
  root.addEventListener("focusin", function () { focus = true; schedule(); });
  root.addEventListener("focusout", function (e) { if (!root.contains(e.relatedTarget)) { focus = false; schedule(); } });
  root.addEventListener("keydown", function (e) {
    if (!controls.contains(e.target) || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault(); choose(index + (e.key === "ArrowRight" ? 1 : -1)); tabs[index].focus();
  });
  root.addEventListener("touchstart", function (e) { startX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
  root.addEventListener("touchend", function (e) {
    if (startX === null) return;
    var dx = e.changedTouches[0].clientX - startX; startX = null;
    if (Math.abs(dx) > 60) choose(index + (dx < 0 ? 1 : -1));
  }, { passive: true });
  document.addEventListener("visibilitychange", schedule);
  if ("IntersectionObserver" in window) new IntersectionObserver(function (e) { offscreen = !e[0].isIntersecting; schedule(); }, { threshold: 0.35 }).observe(root);
  if (stopped) pause.textContent = "Play";
  schedule();
})();
