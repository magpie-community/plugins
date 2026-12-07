async function openConsolePage() {
  const message = document.getElementById("message");
  const retry = document.getElementById("retry");
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    const configured = Number(options?.consolePort);
    const port = Number.isInteger(configured) && configured >= 1024 && configured <= 65535 ? configured : 17865;
    const address = new URL(magpie.service || `http://127.0.0.1:${port}/`);
    location.replace(address.href);
  } catch {
    message.textContent =
      "无法打开 Colab 控制台服务。请确认插件 options 已开启 autoStartConsole: true，或手动运行 node bin/colab-console.mjs 后点击重试。";
    retry.hidden = false;
  }
}

document.getElementById("retry").addEventListener("click", openConsolePage);
openConsolePage();
