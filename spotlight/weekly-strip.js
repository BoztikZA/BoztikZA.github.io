// Compact "Spotlight of the Week" banner (any page with #sp-weekly-strip) and the multi-slot "Featured Spotlight"
// grid (#sp-featured-grid, up to four). Text is set with textContent only; failures leave the sections hidden.
const API = "https://deliver-api.boztik.com/api/public/spotlight";
const IMAGE_PREFIX = API + "/weekly/image/";
const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text != null) n.textContent = text; return n; };

async function weeklyStrip(host) {
  const base = new URL("./weekly/", import.meta.url).href;
  try {
    const res = await fetch(API + "/weekly", { headers: { Accept: "application/json" } });
    const data = res.ok ? await res.json() : {};
    const entry = data.current;
    if (!entry) { host.hidden = true; return; }
    host.replaceChildren();
    const link = el("a", "spw-strip");
    link.href = base;
    if (typeof entry.editorial_image_url === "string" && entry.editorial_image_url.startsWith(IMAGE_PREFIX)) {
      const img = document.createElement("img");
      img.src = entry.editorial_image_url; img.alt = ""; img.width = 160; img.height = 160; img.loading = "lazy"; img.decoding = "async";
      link.append(img);
    }
    const text = el("span", "spw-strip-text");
    text.append(el("small", "", "SPOTLIGHT OF THE WEEK · " + entry.category_label.toUpperCase()));
    text.append(el("strong", "", entry.display_name));
    if (entry.tagline) text.append(el("span", "", entry.tagline));
    link.append(text, el("span", "spw-strip-cta", "Read the story ↗"));
    host.append(link);
    host.hidden = false;
  } catch { host.hidden = true; }
}

async function featuredGrid(host) {
  try {
    const res = await fetch(API + "/featured", { headers: { Accept: "application/json" } });
    const data = res.ok ? await res.json() : {};
    const profiles = Array.isArray(data.profiles) ? data.profiles.slice(0, 4) : [];
    if (!profiles.length) { host.hidden = true; return; }
    const grid = host.querySelector(".sp-featured-grid-items");
    grid.replaceChildren();
    for (const p of profiles) {
      if (typeof p.slug !== "string" || !/^[a-z0-9-]{3,120}$/.test(p.slug)) continue;
      const a = el("a", "sp-featured-tile");
      a.href = "profile.html?slug=" + encodeURIComponent(p.slug);
      a.append(el("span", "sp-featured", "FEATURED"));
      a.append(el("strong", "", p.display_name || p.name || ""));
      if (p.tagline) a.append(el("span", "sp-featured-tile-tag", p.tagline));
      grid.append(a);
    }
    host.hidden = !grid.children.length;
  } catch { host.hidden = true; }
}

// Both sections already hide themselves when their endpoints fail, so no extra probe is needed here.
const w = document.querySelector("#sp-weekly-strip");
if (w) weeklyStrip(w);
const f = document.querySelector("#sp-featured-grid");
if (f) featuredGrid(f);
