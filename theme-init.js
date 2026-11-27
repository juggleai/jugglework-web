// Classic script loaded before first paint so the page never flashes the wrong theme.
// Stores only a non-sensitive display preference: "system" | "light" | "dark".
//
// It also scrubs credentials that ended up in the address bar. A login form submitted natively (before the app
// script attached its handler) turns the fields into ?phone=...&code=...; that would stay in history, screenshots
// and shared links, so the query is dropped before anything else runs.
(function () {
  try {
    var query = window.location.search;
    if (query && /(^|[?&])(phone|code|password|identity|token)=/i.test(query)) {
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    }
  } catch (error) { /* an unusable history API must not block the page */ }
})();

(function () {
  var preference = "system";
  try {
    var stored = window.localStorage.getItem("jugglework.web.theme.v1");
    if (stored === "light" || stored === "dark" || stored === "system") preference = stored;
  } catch (error) { /* storage can be unavailable; fall back to system */ }
  var dark = preference === "dark" || (preference === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePreference = preference;
})();
