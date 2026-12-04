"use strict";

const $ = (id) => document.getElementById(id);
const categories = { top: "上衣", bottom: "裤装", outerwear: "外套", other: "其他" };
const dateFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
const filters = [...document.querySelectorAll("[data-filter]")];
const addDialog = $("add-dialog");
const editDialog = $("edit-dialog");
const deleteDialog = $("delete-dialog");
const staged = new Map();
const photoUrls = new Map();
let database;
let garments = [];
let filter = "all";
let editId;
let deleteId;
let noticeTimer;
let revision = 0;

function message(id, value) {
  const element = $(id);
  element.textContent = value;
  element.hidden = !value;
}

function notice(value) {
  clearTimeout(noticeTimer);
  message("notice", value);
  noticeTimer = setTimeout(() => message("notice", ""), 3300);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("personal-wardrobe", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("garments", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Storage is blocked"));
  });
}

function transaction(mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction("garments", mode);
    const result = operation(tx.objectStore("garments"));
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error ?? new Error("Storage operation interrupted"));
  });
}

function updateGarment(id, changes) {
  return transaction("readwrite", (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, ...changes });
    };
  });
}

function isToday(timestamp) {
  return Boolean(timestamp) && new Date(timestamp).toDateString() === new Date().toDateString();
}

function isOverdue(garment) {
  if (!garment.lastWorn) return true;
  const cutoff = new Date();
  cutoff.setHours(23, 59, 59, 999);
  cutoff.setDate(cutoff.getDate() - 30);
  return garment.lastWorn <= cutoff.getTime();
}

function filteredGarments(items, overdue, selected, query) {
  const source = selected === "overdue" ? overdue : items;
  const term = query.trim().toLocaleLowerCase();
  return source.filter((item) =>
    (selected === "all" || selected === "overdue" || item.category === selected) &&
    item.name.toLocaleLowerCase().includes(term)
  );
}

function photoUrl(garment) {
  if (!photoUrls.has(garment.id)) photoUrls.set(garment.id, URL.createObjectURL(garment.photo));
  return photoUrls.get(garment.id);
}

function cardFor(garment) {
  const card = $("garment").content.firstElementChild.cloneNode(true);
  const img = card.querySelector("img");
  img.src = photoUrl(garment);
  img.alt = garment.name;
  card.querySelector("h3").textContent = garment.name;
  card.querySelector(".category").textContent = categories[garment.category] ?? categories.other;
  const worn = isToday(garment.lastWorn);
  card.querySelector(".last-worn").textContent = worn
    ? "上次穿着 · 今天"
    : garment.lastWorn
      ? "上次穿着 · " + dateFormat.format(new Date(garment.lastWorn))
      : "还没记录穿着";
  const wear = card.querySelector(".wear");
  wear.textContent = worn ? "今天已穿" : "今天穿了";
  wear.setAttribute("aria-label", wear.textContent + " · " + garment.name);
  wear.disabled = worn;
  wear.addEventListener("click", async () => {
    wear.disabled = true;
    try {
      await updateGarment(garment.id, { lastWorn: Date.now() });
      await refresh();
      notice("已记录今天的穿着");
    } catch {
      wear.disabled = false;
      notice("穿着记录保存失败，请重试。");
    }
  });
  const edit = card.querySelector(".edit");
  edit.setAttribute("aria-label", "编辑 · " + garment.name);
  edit.addEventListener("click", () => {
    editId = garment.id;
    $("edit-name").value = garment.name;
    setCategories($("edit-category"), garment.category);
    message("edit-error", "");
    editDialog.showModal();
  });
  return card;
}

function renderCards(id, items) {
  const fragment = document.createDocumentFragment();
  for (const item of items) fragment.append(cardFor(item));
  $(id).replaceChildren(fragment);
}

function render() {
  if (!database) return;
  const overdue = garments.filter(isOverdue).sort(
    (a, b) => (a.lastWorn ?? 0) - (b.lastWorn ?? 0) || b.createdAt - a.createdAt
  );
  $("total").textContent = garments.length;
  $("unworn").textContent = garments.filter((item) => !item.lastWorn).length;
  $("today").textContent = garments.filter((item) => isToday(item.lastWorn)).length;
  $("rediscover").hidden = !overdue.length;
  renderCards("overdue-grid", overdue.slice(0, 4));

  for (const button of filters) button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  const matches = filteredGarments(garments, overdue, filter, $("search").value);
  renderCards("closet-grid", matches);
  const emptyCloset = !garments.length;
  $("empty").hidden = Boolean(matches.length);
  $("empty-title").textContent = emptyCloset ? "衣橱还是空的" : "没找到符合条件的衣物";
  $("empty-help").textContent = emptyCloset ? "拍一件想重新穿起来的衣服。" : "试试其他类别或搜索词。";
  $("empty-add").hidden = !emptyCloset;
}

async function refresh() {
  const version = ++revision;
  const items = await transaction("readonly", (store) => store.getAll());
  if (version !== revision) return;
  garments = items.sort((a, b) => b.createdAt - a.createdAt);
  const ids = new Set(items.map((item) => item.id));
  for (const [id, url] of photoUrls) {
    if (!ids.has(id)) {
      URL.revokeObjectURL(url);
      photoUrls.delete(id);
    }
  }
  render();
  message("storage-error", "");
}

async function refreshView() {
  try {
    await refresh();
  } catch {
    message("storage-error", "暂时读不到衣橱，请刷新后重试。");
  }
}

function setCategories(select, selected) {
  select.replaceChildren(...Object.entries(categories).map(([value, name]) => new Option(name, value)));
  select.value = Object.hasOwn(categories, selected) ? selected : "other";
}

function photoName(file, index) {
  const name = file.name.replace(/\.[^.]+$/, "").trim();
  const generic = /^(img|dsc|photo|image|pxl|mvimg|screenshot)[_ -]*\d/i.test(name);
  return (name && !generic ? name : "衣物 " + index).slice(0, 60);
}

async function resizePhoto(file) {
  if (!file.size || (file.type && !file.type.startsWith("image/"))) throw new Error("Unknown image");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#f4f0e8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const photo = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", .88));
    if (!photo) throw new Error("Photo conversion failed");
    return photo;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function setBusy(dialog, busy) {
  dialog.dataset.busy = String(busy);
  for (const button of dialog.querySelectorAll("button")) button.disabled = busy;
  if (dialog === addDialog) $("save-new").disabled = busy || !staged.size;
}

function isBusy(dialog) {
  return dialog.dataset.busy === "true";
}

function stagePhoto(file, photo) {
  const id = crypto.randomUUID();
  const row = $("pending-item").content.firstElementChild.cloneNode(true);
  const name = row.querySelector("input");
  const category = row.querySelector("select");
  const url = URL.createObjectURL(photo);
  row.querySelector("img").src = url;
  name.value = photoName(file, staged.size + 1);
  setCategories(category, "other");
  const remove = row.querySelector("button");
  remove.setAttribute("aria-label", "移除照片 · " + name.value);
  remove.addEventListener("click", () => {
    URL.revokeObjectURL(url);
    staged.delete(id);
    row.remove();
    $("save-new").disabled = !staged.size;
  });
  staged.set(id, { name, category, photo, url });
  $("pending").append(row);
}

async function choosePhotos(event) {
  const files = [...event.target.files];
  event.target.value = "";
  if (!files.length || isBusy(addDialog)) return;
  setBusy(addDialog, true);
  message("add-status", "正在读取照片…");
  let unreadable = 0;
  for (const file of files) {
    try {
      stagePhoto(file, await resizePhoto(file));
    } catch {
      unreadable++;
    }
  }
  message("add-status", unreadable ? `${unreadable} 张照片无法读取，请尝试 JPG、PNG 或 WebP。` : "");
  setBusy(addDialog, false);
}

for (const button of document.querySelectorAll("[data-add]")) {
  button.addEventListener("click", () => {
    if (database) addDialog.showModal();
    else notice("暂时无法读取衣橱，请刷新后重试。");
  });
}
for (const dialog of [addDialog, editDialog, deleteDialog]) {
  dialog.addEventListener("cancel", (event) => {
    if (isBusy(dialog)) event.preventDefault();
  });
  for (const button of dialog.querySelectorAll("[data-close]")) {
    button.addEventListener("click", () => {
      if (!isBusy(dialog)) dialog.close();
    });
  }
}

$("choose").addEventListener("click", () => $("file-input").click());
$("camera").addEventListener("click", () => $("camera-input").click());
$("file-input").addEventListener("change", choosePhotos);
$("camera-input").addEventListener("change", choosePhotos);
addDialog.addEventListener("close", () => {
  for (const item of staged.values()) URL.revokeObjectURL(item.url);
  staged.clear();
  $("pending").replaceChildren();
  message("add-status", "");
  setBusy(addDialog, false);
});

$("add-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isBusy(addDialog) || !staged.size) return;
  const batch = [...staged].map(([id, item]) => ({
    id, name: item.name.value.trim(), category: item.category.value, photo: item.photo,
    createdAt: Date.now(), lastWorn: null,
  }));
  if (batch.some((item) => !item.name)) {
    message("add-status", "请给每件衣物填写一个名称。");
    return;
  }
  setBusy(addDialog, true);
  try {
    await transaction("readwrite", (store) => {
      for (const item of batch) store.add(item);
    });
  } catch {
    message("add-status", "照片保存失败，请确认浏览器有足够空间后重试。");
    setBusy(addDialog, false);
    return;
  }
  addDialog.close();
  filter = "all";
  $("search").value = "";
  await refreshView();
  notice(`已添加 ${batch.length} 件衣物`);
});

$("edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isBusy(editDialog)) return;
  const name = $("edit-name").value.trim();
  if (!name) {
    message("edit-error", "请填写衣物名称。");
    return;
  }
  setBusy(editDialog, true);
  try {
    await updateGarment(editId, { name, category: $("edit-category").value });
    editDialog.close();
    await refreshView();
    notice("已保存修改");
  } catch {
    message("edit-error", "保存失败，请重试。");
  } finally {
    setBusy(editDialog, false);
  }
});

$("request-delete").addEventListener("click", () => {
  const garment = garments.find((item) => item.id === editId);
  if (!garment) return;
  deleteId = garment.id;
  $("delete-description").textContent = `“${garment.name}”的照片和穿着记录会一起删除。`;
  message("delete-error", "");
  editDialog.close();
  deleteDialog.showModal();
});
$("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isBusy(deleteDialog)) return;
  setBusy(deleteDialog, true);
  try {
    await transaction("readwrite", (store) => store.delete(deleteId));
    deleteDialog.close();
    await refreshView();
    notice("已删除衣物");
  } catch {
    message("delete-error", "删除失败，请重试。");
  } finally {
    setBusy(deleteDialog, false);
  }
});

for (const button of filters) {
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    render();
  });
}
$("search").addEventListener("input", render);
$("view-overdue").addEventListener("click", () => {
  filter = "overdue";
  $("search").value = "";
  render();
  $("closet-title").focus();
});

async function start() {
  try {
    database = await openDatabase();
    await refreshView();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void refreshView();
    });
  } catch {
    message("storage-error", "当前浏览器无法保存衣橱，请在浏览器的普通窗口中重试。");
  }
}
void start();
