(() => {
  const EVERY_MS = 400;
  const MAX_MS = 9000;
  const pending = new Set();
  let next = 0;
  let answered = false;

  function applyTheme(result) {
    try {
      if (!result) return;
      let name = "";
      if (typeof result === "string") name = result;
      else if (result && typeof result === "object") {
        if (typeof result.theme === "string") name = result.theme;
        else if (typeof result.themeName === "string") name = result.themeName;
        else if (result.dark === true) name = "dark";
        else if (result.dark === false) name = "light";
      }
      if (!name) return;
      const normalized = String(name).trim().toLowerCase();
      if (normalized !== "dark" && normalized !== "light") return;
      if (document?.documentElement) {
        document.documentElement.setAttribute("data-theme", normalized);
      }
    } catch {
      // ignore theme detection issues
    }
  }

  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const msg = event.data;
    if (!msg || msg.magpie !== 1) return;
    if (msg.event) {
      answered = true;
      applyTheme(msg.result);
      return;
    }
    if (!pending.has(msg.id)) return;
    pending.delete(msg.id);
    answered = true;
    globalThis.__magpieHello = msg.result;
    applyTheme(msg.result);
  });

  function hello() {
    if (answered) return;
    const id = "pojia-boot-" + ++next;
    pending.add(id);
    try {
      parent.postMessage({ magpie: 1, id, method: "hello", params: {} }, "*");
    } catch {
      pending.delete(id);
    }
  }

  hello();
  const timer = setInterval(hello, EVERY_MS);
  setTimeout(() => clearInterval(timer), MAX_MS);
  addEventListener("pagehide", () => clearInterval(timer));
})();
