const list = document.querySelector("#list");
const search = document.querySelector("#search");
const save = document.querySelector("#save");
const restore = document.querySelector("#restore");
const toggle = document.querySelector("#toggle");
const status = document.querySelector("#status");
const ids = new Map();
let selected = new Set();
let inventorySelection = false;

function render() {
  const query = search.value.trim().toLowerCase();
  const items = [...ids.entries()].filter(([, model]) => !query || model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query));
  list.innerHTML = items.length ? "" : "<p class='empty'>没有匹配的模型。</p>";
  for (const [id, model] of items) {
    const label = document.createElement("label");
    label.className = "model";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = id;
    box.checked = selected.has(id);
    box.addEventListener("change", () => box.checked ? selected.add(id) : selected.delete(id));
    const title = document.createElement("strong");
    title.textContent = model.name;
    const route = document.createElement("span");
    route.textContent = id;
    const description = document.createElement("div");
    description.append(title, route);
    label.append(box, description);
    list.append(label);
  }
}

function setStatus(message, success = false) {
  status.textContent = message;
  status.classList.toggle("success", success);
}

try {
  const inventory = await (await fetch("inventory")).json();
  document.querySelector("#account").textContent = `快选模型 · ${inventory.account}`;
  selected = new Set(inventory.selected ?? inventory.models.map(model => model.id));
  inventorySelection = Array.isArray(inventory.selected);
  restore.disabled = !inventorySelection;
  for (const model of inventory.models) ids.set(model.id, model);
  render();
} catch (error) {
  document.querySelector("#account").textContent = "模型快选不可用";
  setStatus(error.message || "读取目录失败，请重新打开。");
  save.disabled = restore.disabled = toggle.disabled = true;
}

search.addEventListener("input", render);
toggle.addEventListener("click", () => {
  const query = search.value.trim().toLowerCase();
  const matches = [...ids.entries()].filter(([, model]) => !query || model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query));
  const shouldSelect = !matches.every(([id]) => selected.has(id));
  for (const [id] of matches) shouldSelect ? selected.add(id) : selected.delete(id);
  toggle.textContent = shouldSelect ? "取消全选" : "全选";
  render();
});

async function submit(selection) {
  save.disabled = restore.disabled = toggle.disabled = true;
  setStatus(selection === null ? "正在恢复全部模型…" : "正在保存模型选择…");
  try {
    const data = await (await fetch("selection", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection }) })).json();
    if (data.success) {
      setStatus(data.message, true);
      return;
    }
    throw new Error(data.error || "保存失败");
  } catch (error) {
    setStatus(error.message || "保存失败，请重试。");
    save.disabled = toggle.disabled = false;
    restore.disabled = !inventorySelection;
  }
}

save.addEventListener("click", () => submit([...selected].sort()));
restore.addEventListener("click", () => submit(null));
