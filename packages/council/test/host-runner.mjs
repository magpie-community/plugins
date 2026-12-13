const [, , moduleUrl, optionsJSON] = process.argv;
const mod = await import(moduleUrl);
await mod.default.server({}, JSON.parse(optionsJSON));
console.log("READY");
setInterval(() => {}, 1000);
