// Spotlight 2.0 spans a static site and a separately deployed Worker. The site must never offer a feature whose API
// is not live yet (for example the day the site is published before the Worker/migration). One cheap read-only probe
// decides; any failure means "not available", so the pre-2.0 experience is shown unchanged.
const PROBE = "https://deliver-api.boztik.com/api/public/spotlight/weekly";
let cached = null;
export function spotlightV2Available() {
  if (!cached) {
    cached = fetch(PROBE, { headers: { Accept: "application/json" } })
      .then(res => (res.ok ? res.json() : null))
      .then(data => Boolean(data && data.ok === true && Object.prototype.hasOwnProperty.call(data, "current")))
      .catch(() => false);
  }
  return cached;
}
