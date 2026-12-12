(async () => {
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    location.replace(magpie.service || `http://127.0.0.1:${options.pagePort || 48196}/`);
  } catch (error) {
    document.getElementById("loading").textContent = `管理页未能连接：${error.message}。请确认插件已开启。`;
  }
})();
