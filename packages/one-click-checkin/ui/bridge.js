(() => {
  const root = document.documentElement;
  const safeKey = /^[a-z0-9-]{1,40}$/i;
  const safeValue = /^[#a-zA-Z0-9%(),.\s/+-]{1,160}$/;
  // An action posted while this page is still loading must not be lost:
  // app.js asks for it once, after its listener is in place.
  let pendingAction = null;

  function apply(theme) {
    if (!theme || typeof theme !== "object") return;
    if (typeof theme.dark === "boolean") {
      root.dataset.theme = theme.dark ? "dark" : "light";
    }
    if (typeof theme.lang === "string" && theme.lang) {
      root.lang = theme.lang;
    }
    if (theme.tokens && typeof theme.tokens === "object") {
      for (const [key, value] of Object.entries(theme.tokens)) {
        if (!safeKey.test(key) || typeof value !== "string" || !safeValue.test(value)) continue;
        root.style.setProperty(`--magpie-${key}`, value);
      }
    }
  }

  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (!message || message.magpie !== 1) return;
    if (message.event === "theme") apply(message.data);
    if (
      message.event === "action" &&
      message.data &&
      (message.data.id === "checkin-all" ||
        message.data.id === "checkin-all-toolbar")
    ) {
      pendingAction = message.data.id;
      dispatchEvent(
        new CustomEvent("magpie:checkin-action", { detail: message.data }),
      );
    }
  });

  window.magpiePendingCheckinAction = () => {
    const id = pendingAction;
    pendingAction = null;
    return id;
  };
})();
