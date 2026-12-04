/* Boztik Photo Check-Up — pure analysis and correction maths. No DOM, no network. Shared with the Node tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PhotoCheckCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var PAPERS = [
    { name: "10 × 15 cm", mm: [102, 152] }, { name: "13 × 18 cm", mm: [127, 178] },
    { name: "A5", mm: [148, 210] }, { name: "A4", mm: [210, 297] },
    { name: "A3", mm: [297, 420] }, { name: "A2", mm: [420, 594] }
  ];

  /** Effective PPI and crop loss when a photo is cropped to fill each paper size (orientation follows the photo). */
  function printSizes(width, height) {
    var long = Math.max(width, height), short = Math.min(width, height);
    return PAPERS.map(function (p) {
      var shortIn = p.mm[0] / 25.4, longIn = p.mm[1] / 25.4;
      var ppi = Math.min(long / longIn, short / shortIn);
      var crop = Math.max(0, 1 - (longIn * shortIn * ppi * ppi) / (long * short));
      var rating = ppi >= 250 ? "excellent" : ppi >= 200 ? "good" : ppi >= 150 ? "fair" : "soft";
      return { name: p.name, ppi: Math.floor(ppi), cropPercent: Math.round(crop * 100), rating: rating };
    });
  }

  function luma(r, g, b) { return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b); }

  function percentile(hist, total, fraction) {
    var target = total * fraction, sum = 0;
    for (var i = 0; i < 256; i++) { sum += hist[i]; if (sum > target) return i; }
    return 255;
  }

  /** Statistics from RGBA pixels. The outer 5% is ignored so scanner borders do not hide fading. */
  function analyse(data, width, height) {
    var hr = new Array(256).fill(0), hg = hr.slice(), hb = hr.slice(), hl = hr.slice();
    var mx = Math.floor(width * 0.05), my = Math.floor(height * 0.05);
    var total = 0, mid = 0, sr = 0, sg = 0, sb = 0, spread = 0, du = 0, dv = 0, duu = 0, dvv = 0;
    for (var y = my; y < height - my; y++) {
      for (var x = mx; x < width - mx; x++) {
        var i = (y * width + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2], l = luma(r, g, b);
        hr[r]++; hg[g]++; hb[b]++; hl[l]++; total++;
        var u = r - g, v = g - b;
        du += u; dv += v; duu += u * u; dvv += v * v;
        spread += Math.max(r, g, b) - Math.min(r, g, b);
        if (l > 50 && l < 205) { sr += r; sg += g; sb += b; mid++; }
      }
    }
    total = total || 1;
    function range(h) { return [percentile(h, total, 0.005), percentile(h, total, 0.995)]; }
    var tones = range(hl);
    var variation = Math.sqrt(Math.max(0, duu / total - Math.pow(du / total, 2))) + Math.sqrt(Math.max(0, dvv / total - Math.pow(dv / total, 2)));
    var meanSpread = spread / total;
    var m = mid || 1, avg = [sr / m, sg / m, sb / m];
    var monochrome = variation < 14;
    var cast = null;
    if (!monochrome && mid > total * 0.05) {
      var warm = (avg[0] + avg[1]) / 2 - avg[2], red = avg[0] - (avg[1] + avg[2]) / 2, blue = avg[2] - (avg[0] + avg[1]) / 2;
      if (warm > 28 && avg[1] - avg[2] > 18) cast = "yellow";
      else if (red > 32) cast = "red";
      else if (blue > 28) cast = "blue";
    }
    var clippedDark = 0, clippedLight = 0;
    for (var k = 0; k <= 2; k++) { clippedDark += hl[k]; clippedLight += hl[255 - k]; }
    return {
      tones: tones, channels: [range(hr), range(hg), range(hb)],
      faded: tones[1] - tones[0] < 190 || tones[0] > 40,
      monochrome: monochrome, toned: monochrome && meanSpread > 12, cast: cast,
      clippedDarkPercent: Math.round(clippedDark / total * 1000) / 10,
      clippedLightPercent: Math.round(clippedLight / total * 1000) / 10
    };
  }

  /** One lookup table per RGB channel. "colour" balances channels separately; "tone" keeps the existing tint. */
  function buildLuts(stats, strength, mode) {
    var s = Math.min(1, Math.max(0, strength));
    return [0, 1, 2].map(function (c) {
      var pair = mode === "colour" ? stats.channels[c] : stats.tones;
      var lo = pair[0], hi = pair[1];
      // Never stretch a very narrow range to full scale: that only amplifies noise and invents contrast.
      if (hi - lo < 96) { var centre = (hi + lo) / 2; lo = Math.max(0, centre - 48); hi = Math.min(255, lo + 96); lo = hi - 96; }
      var lut = new Uint8ClampedArray(256);
      for (var v = 0; v < 256; v++) {
        var stretched = Math.min(255, Math.max(0, (v - lo) * 255 / (hi - lo)));
        lut[v] = Math.round(v * (1 - s) + stretched * s);
      }
      return lut;
    });
  }

  function applyLuts(data, luts) {
    for (var i = 0; i < data.length; i += 4) {
      data[i] = luts[0][data[i]]; data[i + 1] = luts[1][data[i + 1]]; data[i + 2] = luts[2][data[i + 2]];
    }
    return data;
  }

  /** Scales dimensions down so that width × height stays within maxPixels. */
  function fitWithin(width, height, maxPixels) {
    var scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
    return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
  }

  return { printSizes: printSizes, analyse: analyse, buildLuts: buildLuts, applyLuts: applyLuts, fitWithin: fitWithin };
});
