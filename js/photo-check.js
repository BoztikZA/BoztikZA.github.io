/* Boztik Photo Check-Up — page controller. The photo is decoded and processed in this browser tab only:
   nothing here sends the file, its pixels, its name or its measurements anywhere. */
(function () {
  "use strict";
  var core = window.PhotoCheckCore;
  var $ = function (id) { return document.getElementById(id); };
  var input = $("pc-file"), drop = $("pc-drop"), status = $("pc-status"), results = $("pc-results");
  if (!core || !input) return;

  var MAX_FILE_BYTES = 40 * 1024 * 1024;
  var MAX_EXPORT_PIXELS = 16000000; // iOS Safari refuses canvases much above 16.7 MP
  var PREVIEW_PIXELS = 900000;
  var state = null, job = 0;

  function track(action) {
    // Event name only. Never add file names, dimensions or anything derived from the photo.
    if (typeof window.gtag === "function") window.gtag("event", "boztik_action", { action: action, destination: "/photo-check.html", position: "content", page_key: "tools" });
  }
  function say(message) { status.textContent = message; }

  function canvasFrom(source, w, h) {
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNGs flatten onto white, as paper would
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, w, h);
    return c;
  }

  function decode(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: "from-image" }).catch(function () { return decodeWithImg(file); });
    }
    return decodeWithImg(file);
  }
  function decodeWithImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("decode")); };
      img.src = url;
    });
  }

  function load(file) {
    if (!file) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name)) return say("That is not an image file. Choose a JPG, PNG or WebP photo.");
    if (file.size > MAX_FILE_BYTES) return say("That file is over 40 MB. Export a smaller JPG or PNG copy and try again.");
    var mine = ++job;
    say("Checking your photo…");
    decode(file).then(function (image) {
      if (mine !== job) return;
      var width = image.width || image.naturalWidth, height = image.height || image.naturalHeight;
      if (!width || !height) throw new Error("empty");
      var exportSize = core.fitWithin(width, height, MAX_EXPORT_PIXELS);
      var full = canvasFrom(image, exportSize[0], exportSize[1]);
      if (image.close) image.close();
      var p = core.fitWithin(full.width, full.height, PREVIEW_PIXELS);
      var preview = canvasFrom(full, p[0], p[1]);
      var pixels = preview.getContext("2d").getImageData(0, 0, p[0], p[1]);
      state = { width: width, height: height, full: full, preview: preview, pixels: pixels, stats: core.analyse(pixels.data, p[0], p[1]) };
      var mode = state.stats.monochrome ? "tone" : "colour";
      document.querySelector('input[name="pc-mode"][value="' + mode + '"]').checked = true;
      $("pc-strength").value = state.stats.faded || state.stats.cast ? 80 : 35;
      results.hidden = false;
      renderFindings(); renderPrint(); renderPreview();
      say("Done. Your photo stayed on this device.");
      $("pc-results-title").focus();
      track("photo_check_run");
    }).catch(function () {
      if (mine !== job) return;
      say("This browser could not open that photo. HEIC files often need converting to JPG first.");
    });
  }

  function mode() { return document.querySelector('input[name="pc-mode"]:checked').value; }
  function luts() { return core.buildLuts(state.stats, Number($("pc-strength").value) / 100, mode()); }

  function renderPreview() {
    var before = $("pc-before"), after = $("pc-after"), p = state.preview;
    before.width = after.width = p.width; before.height = after.height = p.height;
    before.getContext("2d").drawImage(p, 0, 0);
    var copy = new ImageData(new Uint8ClampedArray(state.pixels.data), p.width, p.height);
    core.applyLuts(copy.data, luts());
    after.getContext("2d").putImageData(copy, 0, 0);
    $("pc-strength-value").textContent = $("pc-strength").value + "%";
    $("pc-compare").style.maxWidth = Math.round(Math.min(p.width, 560 * p.width / p.height)) + "px";
    split();
  }
  function split() { $("pc-compare").style.setProperty("--pc-split", $("pc-split").value + "%"); }

  function finding(title, text, href, link) {
    var li = document.createElement("li"), h = document.createElement("h3"), p = document.createElement("p");
    h.textContent = title; p.textContent = text; li.appendChild(h); li.appendChild(p);
    if (href) { var a = document.createElement("a"); a.href = href; a.textContent = link + " →"; li.appendChild(a); }
    return li;
  }

  function renderFindings() {
    var s = state.stats, list = $("pc-findings");
    list.textContent = "";
    var mp = (state.width * state.height / 1e6).toFixed(1);
    list.appendChild(finding("Size: " + state.width + " × " + state.height + " px", mp + " megapixels. This sets how large it can print; see the table below.", "guide-image-resolution-dpi.html", "How resolution and PPI work"));
    if (s.faded) list.appendChild(finding("Tones look faded or flat", "The darkest and lightest areas sit well inside the full range. This is common in aged prints, and also in deliberately soft or misty photos.", "guide-faded-photo-colour-correction.html", "Correct faded photos properly"));
    else list.appendChild(finding("Tonal range looks healthy", "The photo already uses most of the range from dark to light."));
    if (s.cast) list.appendChild(finding("Possible " + s.cast + " colour cast", "The mid-tones lean " + s.cast + ". Sunsets, warm lamps or strongly coloured scenes can read the same way, so trust your eyes.", "guide-photo-colour-management.html", "Manage photo colour"));
    if (s.monochrome) list.appendChild(finding(s.toned ? "Toned monochrome (such as sepia)" : "Black and white", "Keep tint is selected so the character of the original is preserved."));
    if (s.clippedDarkPercent > 3 || s.clippedLightPercent > 3) list.appendChild(finding("Some detail is clipped", s.clippedDarkPercent + "% is near pure black and " + s.clippedLightPercent + "% near pure white. Detail lost there cannot be recovered by levels; a better scan may help.", "guide-scanning-old-photos.html", "Scan without losing detail"));
  }

  function renderPrint() {
    var body = $("pc-print"), labels = { excellent: "Excellent", good: "Good", fair: "Fine at arm's length", soft: "Likely to look soft" };
    body.textContent = "";
    core.printSizes(state.width, state.height).forEach(function (row) {
      var tr = document.createElement("tr");
      [row.name, row.ppi + " PPI", labels[row.rating], row.cropPercent ? "about " + row.cropPercent + "%" : "none"].forEach(function (v, i) {
        var cell = document.createElement(i ? "td" : "th"); if (!i) cell.scope = "row"; cell.textContent = v; tr.appendChild(cell);
      });
      tr.setAttribute("data-rating", row.rating);
      body.appendChild(tr);
    });
  }

  function correctedFull() {
    var c = canvasFrom(state.full, state.full.width, state.full.height), ctx = c.getContext("2d");
    var data = ctx.getImageData(0, 0, c.width, c.height);
    core.applyLuts(data.data, luts());
    ctx.putImageData(data, 0, 0);
    return c;
  }

  function comparisonCard() {
    var after = correctedFull(), w = 800, h = Math.round(w * after.height / after.width);
    if (h > 1200) { h = 1200; w = Math.round(h * after.width / after.height); }
    var c = document.createElement("canvas"); c.width = Math.max(w * 2 + 12, 720); c.height = h + 96;
    var ctx = c.getContext("2d"), left = Math.round((c.width - (w * 2 + 12)) / 2);
    ctx.fillStyle = "#050806"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(state.full, left, 0, w, h); ctx.drawImage(after, left + w + 12, 0, w, h);
    ctx.font = "700 22px Inter, Arial, sans-serif"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#f6fff4"; ctx.textAlign = "left"; ctx.fillText("BEFORE  →  AFTER", 24, h + 48);
    ctx.fillStyle = "#8eff3d"; ctx.textAlign = "right"; ctx.fillText("boztik.com/photo-check.html", c.width - 24, h + 48);
    return c;
  }

  function toFile(canvas, name) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) { blob ? resolve(new File([blob], name, { type: "image/jpeg" })) : reject(new Error("export")); }, "image/jpeg", 0.93);
    });
  }
  function save(file) {
    var url = URL.createObjectURL(file), a = document.createElement("a");
    a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  function exportImage(build, name, action, share) {
    if (!state) return;
    say("Preparing your image…");
    setTimeout(function () { // let the status paint before the synchronous pixel work
      Promise.resolve().then(function () { return toFile(build(), name); }).then(function (file) {
        if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
          return navigator.share({ files: [file], title: "Photo before and after" }).then(function () { say("Shared."); track(action); });
        }
        save(file); say("Saved to your downloads."); track(action);
      }).catch(function (error) {
        say(error && error.name === "AbortError" ? "Sharing cancelled." : "This device could not create the image. Try a smaller photo.");
      });
    }, 30);
  }

  input.addEventListener("change", function () { load(input.files && input.files[0]); input.value = ""; });
  ["dragenter", "dragover"].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add("is-over"); }); });
  ["dragleave", "drop"].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove("is-over"); }); });
  drop.addEventListener("drop", function (e) { load(e.dataTransfer && e.dataTransfer.files[0]); });
  var pending = 0;
  function queuePreview() { if (!state || pending) return; pending = requestAnimationFrame(function () { pending = 0; renderPreview(); }); }
  $("pc-strength").addEventListener("input", queuePreview);
  document.querySelectorAll('input[name="pc-mode"]').forEach(function (r) { r.addEventListener("change", queuePreview); });
  $("pc-split").addEventListener("input", split);
  $("pc-download").addEventListener("click", function () { exportImage(correctedFull, "boztik-corrected-photo.jpg", "photo_check_download", false); });
  $("pc-card").addEventListener("click", function () { exportImage(comparisonCard, "boztik-before-after.jpg", "photo_check_share", true); });
})();
