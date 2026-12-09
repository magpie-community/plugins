import { localStamp } from './view.js';
const root=document.querySelector('#quality-ops-plugin');
const reducedMotion=matchMedia('(prefers-reduced-motion:reduce)');
const states={
      healthy: { text: "满血", tone: "pass", transition: "recovery" },
      degraded: { text: "降智", tone: "fail", transition: "decline" },
      pending: { text: "待判定", tone: "neutral", transition: "pending" },
    };
function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function formatInterval(minutes) {
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}

function setupStatusImages() {
  const scale = 3;
  const glyphSize = 21;
  const tiles = ["recovery", "healthy", "pending", "decline", "degraded"];
  const palette = create("span", "qo-status-palette");
  palette.hidden = true;
  root.append(palette);
  const canvas = create("canvas");
  const context = canvas.getContext("2d");
  const glyphCanvas = create("canvas");
  glyphCanvas.width = glyphCanvas.height = glyphSize * scale;
  const glyphContext = glyphCanvas.getContext("2d");
  const atlas = new Image();
  const cache = new Map();
  const recipes = new WeakMap();
  const fontFamily = getComputedStyle(root).fontFamily;

  function paintQualityGlyph(glyph, color, left, top) {
    if (!atlas.naturalWidth) return;
    const tile = tiles.indexOf(glyph);
    const tileWidth = atlas.naturalWidth / 3;
    const tileHeight = atlas.naturalHeight / 2;
    const size = glyphCanvas.width;
    glyphContext.clearRect(0, 0, size, size);
    glyphContext.drawImage(atlas, tile % 3 * tileWidth, Math.floor(tile / 3) * tileHeight, tileWidth, tileHeight, 0, 0, size, size);
    glyphContext.globalCompositeOperation = "source-in";
    glyphContext.fillStyle = color;
    glyphContext.fillRect(0, 0, size, size);
    glyphContext.globalCompositeOperation = "source-over";
    context.drawImage(glyphCanvas, left, top, glyphSize, glyphSize);
  }

  function paintRouteGlyph(enabled, left, middle) {
    context.strokeStyle = context.fillStyle;
    context.beginPath();
    context.roundRect(left + .5, middle - 3.5, 11, 7, 3.5);
    context.stroke();
    context.beginPath();
    context.arc(left + (enabled ? 8 : 4), middle, 1.8, 0, 2 * Math.PI);
    context.fill();
  }

  function rasterize(recipe) {
    const { tone, glyph, enabled, segments } = recipe;
    const route = typeof enabled === "boolean";
    const height = route ? 22 : 26;
    const inset = route ? 4 : 3;
    const gap = route ? 3 : 4;
    const textStart = inset + (route ? 12 : glyphSize) + gap;
    const runs = segments.map(([text, weight]) => {
      const font = `${weight} 11px ${fontFamily}`;
      context.font = font;
      return { text, font, width: context.measureText(text).width };
    });
    const width = textStart + runs.reduce((sum, run) => sum + Math.ceil(run.width) + gap, 0) + (route ? 2 : 3);
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.scale(scale, scale);
    palette.dataset.tone = tone;
    const { color, backgroundColor } = getComputedStyle(palette);
    context.fillStyle = backgroundColor;
    context.beginPath();
    context.roundRect(0, 0, width, height, height / 2);
    context.fill();
    context.fillStyle = color;
    if (route) paintRouteGlyph(enabled, inset, height / 2);
    else paintQualityGlyph(glyph, color, inset, (height - glyphSize) / 2);
    context.textBaseline = "middle";
    let left = textStart;
    for (const run of runs) {
      context.font = run.font;
      context.fillText(run.text, left, height / 2);
      left += run.width + gap;
    }
    return { width, height, source: canvas.toDataURL("image/png") };
  }

  function paint(image) {
    const recipe = recipes.get(image);
    const key = JSON.stringify(recipe);
    if (!cache.has(key)) cache.set(key, rasterize(recipe));
    const { width, height, source } = cache.get(key);
    image.width = width;
    image.height = height;
    image.src = source;
  }

  function refresh() {
    cache.clear();
    root.querySelectorAll(".qo-status-image").forEach(paint);
  }

  atlas.addEventListener("load", refresh, { once: true });
  atlas.src = getComputedStyle(palette).maskImage.slice(5, -2);
  document.fonts?.ready.then(refresh);
  for (const query of ["(prefers-color-scheme: dark)", "(forced-colors: active)"]) {
    matchMedia(query).addEventListener("change", refresh);
  }

  return (kind, alt, recipe) => {
    const image = create("img", `qo-status-image qo-${kind}-badge`);
    image.alt = alt;
    image.draggable = false;
    recipes.set(image, recipe);
    paint(image);
    return image;
  };
}

function qualityBadge(quality, previous) {
  const state = states[quality];
  const changed = previous && previous !== quality;
  const held = previous === quality;
  const segments = [[state.text, 670]];
  if (changed) segments.unshift([`原 ${states[previous].text}`, 450]);
  if (held) segments.push(["保持", 450]);
  const alt = changed ? `原 ${states[previous].text}，变为${state.text}` : held ? `${state.text}，保持` : state.text;
  return statusImage("quality", alt, { tone: state.tone, glyph: changed ? state.transition : quality, segments });
}

function routeBadge(enabled) {
  const text = enabled ? "启用" : "禁用";
  return statusImage("route", text, { tone: enabled ? "route-on" : "route-off", enabled, segments: [[text, 630]] });
}

function quotaLine(label, used) {
  const line = create("div", "qo-quota-line");
  const meter = create("progress");
  meter.max = 100;
  meter.value = used;
  meter.setAttribute("aria-label", `${label}额度已用 ${used}%`);
  if (used >= 100) meter.dataset.full = "";
  line.append(create("span", "", label), meter, create("strong", "qo-number", `${used}%`));
  return line;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createSnapMotion(render) {
  let position = 0;
  let frame;

  function stop() {
    cancelAnimationFrame(frame);
  }

  function jumpTo(target) {
    stop();
    position = target;
    render(position);
  }

  function animateTo(target, velocity = 0, response = 22) {
    stop();
    const offset = position - target;
    if (reducedMotion.matches || Math.abs(offset) < .002) {
      jumpTo(target);
      return;
    }
    const start = performance.now();
    function tick(now) {
      const seconds = Math.max(0, now - start) / 1000;
      const distance = (offset + (velocity + response * offset) * seconds) * Math.exp(-response * seconds);
      if (seconds > .46 || (seconds > .1 && Math.abs(distance) < .002)) {
        jumpTo(target);
        return;
      }
      position = target + distance;
      render(position);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }

  return { get position() { return position; }, stop, jumpTo, animateTo };
}

function bindSnapGestures(surface, motion, { axis, step, bounds, select, wheelTarget = surface, canWheel = () => true, skipPointer = () => false }) {
  let drag;
  let wheel;
  let wheelTimer;
  let blockClick = false;
  const coordinate = (event) => axis === "x" ? event.clientX : event.clientY;
  const crossCoordinate = (event) => axis === "x" ? event.clientY : event.clientX;

  function clearWheel() {
    clearTimeout(wheelTimer);
    wheel = undefined;
  }

  function resist(position) {
    const [min, max] = bounds();
    const edge = clamp(position, min, max);
    const excess = position - edge;
    return edge + excess * .27 / (1 + Math.abs(excess));
  }

  function snap(position, origin, velocity = 0, threshold = .34) {
    const [min, max] = bounds();
    const projected = position + clamp(velocity * .085, -.66, .66);
    const distance = projected - origin;
    const offset = Math.abs(distance) >= threshold ? Math.sign(distance) : 0;
    const nearest = offset ? origin + offset * Math.max(1, Math.round(Math.abs(distance))) : origin;
    select(clamp(nearest, min, max), clamp(velocity, -8, 8));
  }

  function finishWheel() {
    if (!wheel) return;
    const { position, origin } = wheel;
    clearWheel();
    snap(position, origin, 0, axis === "x" ? .1 : undefined);
  }

  wheelTarget.addEventListener("wheel", (event) => {
    const [min, max] = bounds();
    if (min === max || drag?.active || event.ctrlKey || event.metaKey || !canWheel(event)) return;
    const { deltaMode, deltaX, deltaY } = event;
    const delta = axis === "x" && Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
    if (!delta) return;
    event.preventDefault();
    wheel ??= { position: motion.position, origin: clamp(Math.round(motion.position), min, max) };
    const pixels = delta * (deltaMode === 1 ? 16 : deltaMode === 2 ? 110 : 1);
    wheel.position = clamp(wheel.position + pixels / (axis === "x" ? 135 : 105), min - .65, max + .65);
    if (!reducedMotion.matches) motion.animateTo(resist(wheel.position), 0, 40);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(finishWheel, 92);
  }, { passive: false });

  surface.addEventListener("pointerdown", (event) => {
    blockClick = false;
    const [min, max] = bounds();
    if (min === max || !event.isPrimary || event.button !== 0 || skipPointer(event)) return;
    drag = { id: event.pointerId, start: coordinate(event), cross: crossCoordinate(event), active: false };
  });
  surface.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    if (!(event.buttons & 1)) { finishDrag(event); return; }
    const distance = drag.start - coordinate(event);
    if (!drag.active) {
      if (Math.abs(distance) < Math.max(5, Math.abs(crossCoordinate(event) - drag.cross))) return;
      clearWheel();
      motion.stop();
      const [min, max] = bounds();
      const origin = clamp(Math.round(motion.position), min, max);
      Object.assign(drag, { active: true, startPosition: motion.position, origin, last: motion.position, time: event.timeStamp, velocity: 0 });
      surface.setPointerCapture(event.pointerId);
      surface.dataset.dragging = "";
    }
    event.preventDefault();
    const position = drag.startPosition + distance / Math.max(1, step());
    const elapsed = event.timeStamp - drag.time;
    if (elapsed > 0) drag.velocity = (position - drag.last) * 1000 / Math.max(8, elapsed);
    drag.last = position;
    drag.time = event.timeStamp;
    if (!reducedMotion.matches) motion.jumpTo(resist(position));
  });

  function finishDrag(event) {
    if (event.pointerId !== drag?.id) return;
    const { active, last, origin, time, velocity } = drag;
    drag = undefined;
    surface.removeAttribute("data-dragging");
    if (!active) return;
    blockClick = event.type === "pointerup";
    if (event.type === "pointerup") snap(last, origin, event.timeStamp - time < 75 ? velocity : 0);
    else select(origin);
  }

  surface.addEventListener("pointerup", finishDrag);
  surface.addEventListener("pointercancel", finishDrag);
  surface.addEventListener("lostpointercapture", finishDrag);
  surface.addEventListener("pointerleave", () => { if (!drag?.active) drag = undefined; });
  surface.addEventListener("click", (event) => {
    if (!blockClick || !event.detail) return;
    blockClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  return { clearWheel, finishWheel };
}

function setupRoundsWheel(input) {
  const wheel = input.closest("[data-round-wheel]");
  const track = create("div", "qo-round-track");
  track.setAttribute("aria-hidden", "true");
  wheel.prepend(track);
  const min = Number(input.min);
  const max = input.max ? Number(input.max) : Number.MAX_SAFE_INTEGER;
  input.max = String(max);
  const slots = Array.from({ length: 7 }, () => create("span", "qo-round-option"));
  track.append(...slots);
  let value = Number(input.value);
  const stride = () => Number.parseFloat(getComputedStyle(wheel).getPropertyValue("--qo-round-step"));
  const motion = createSnapMotion(paint);
  const gestures = bindSnapGestures(wheel, motion, {
    axis: "y",
    step: stride,
    bounds: () => input.disabled ? [value, value] : [min, max],
    select,
  });

  function paint(position) {
    const moving = Math.abs(position - value) >= .002;
    wheel.toggleAttribute("data-moving", moving);
    const first = Math.round(position) - 3;
    slots.forEach((slot, index) => {
      const round = first + index;
      const offset = round - position;
      const distance = Math.abs(offset);
      slot.hidden = round < min || round > max;
      slot.textContent = String(round);
      slot.style.setProperty("--qo-round-offset", offset);
      slot.style.setProperty("--qo-round-opacity", !moving && round === value ? 0 : Math.max(0, 1 - distance * .39));
      slot.style.setProperty("--qo-round-scale", Math.max(.48, 1 - distance * .24));
      slot.style.fontWeight = distance < .5 ? "650" : "450";
    });
  }

  function select(next, velocity = 0) {
    value = next;
    input.valueAsNumber = next;
    input.dispatchEvent(new Event("change", {bubbles:true}));
    motion.animateTo(next, velocity);
  }

  function sync() {
    if (!Number.isInteger(input.valueAsNumber) || !input.validity.valid) return;
    gestures.clearWheel();
    value = input.valueAsNumber;
    motion.jumpTo(value);
  }

  input.addEventListener("input", sync);
  input.addEventListener("focus", () => {
    gestures.finishWheel();
    motion.jumpTo(value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    gestures.clearWheel();
    select(clamp(value + (event.key === "ArrowUp" ? 1 : -1), min, max));
  });
  wheel.addEventListener("click", (event) => {
    if (input.disabled || event.target === input) return;
    const rect = wheel.getBoundingClientRect();
    const row = Math.round((event.clientY - rect.top - rect.height / 2) / stride());
    const next = Math.round(motion.position) + row;
    if (next < min || next > max) return;
    gestures.clearWheel();
    input.focus({ preventScroll: true });
    select(next);
  });
  sync();
  return { sync, finish: gestures.finishWheel };
}

function setupHistoryCalendar(field) {
  const control = root.querySelector("[data-history-calendar-control]");
  const calendar = control.querySelector("[popover]");
  if (typeof calendar.showPopover !== "function") return;
  const trigger = control.querySelector("[popovertarget]");
  const label = trigger.querySelector("[data-history-date-label]");
  const heading = calendar.querySelector("[data-date-month]");
  const grid = calendar.querySelector("[data-date-grid]");
  const today = () => localStamp(Date.now()).date;
  let month;

  function renderMonth() {
    const year = month.getUTCFullYear();
    const monthIndex = month.getUTCMonth();
    const currentDate = today();
    heading.textContent = `${year} 年 ${monthIndex + 1} 月`;
    const first = new Date(month);
    first.setUTCDate(1 - (first.getUTCDay() + 6) % 7);
    const days = Array.from({ length: 42 }, () => {
      const day = create("button", "qo-date-day cursor-interaction", first.getUTCDate());
      const date = first.toISOString().slice(0, 10);
      day.type = "button";
      day.dataset.date = date;
      day.setAttribute("aria-label", `${first.getUTCFullYear()} 年 ${first.getUTCMonth() + 1} 月 ${first.getUTCDate()} 日`);
      day.setAttribute("aria-pressed", String(date === field.value));
      day.toggleAttribute("data-other-month", first.getUTCMonth() !== monthIndex);
      if (date === currentDate) day.setAttribute("aria-current", "date");
      first.setUTCDate(first.getUTCDate() + 1);
      return day;
    });
    grid.replaceChildren(...days);
  }

  function chooseDate(date) {
    field.value = date;
    label.textContent = field.value || "全部日期";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    calendar.hidePopover();
    trigger.focus({ preventScroll: true });
  }

  function moveMonth(offset) {
    month.setUTCMonth(month.getUTCMonth() + offset);
    renderMonth();
  }

  calendar.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "open") return;
    const date = field.value || today();
    month = new Date(`${date}T00:00:00Z`);
    month.setUTCDate(1);
    renderMonth();
  });
  calendar.addEventListener("toggle", (event) => {
    if (event.newState !== "open") return;
    const focusedDay = grid.querySelector('[aria-pressed="true"]') ?? grid.querySelector('[aria-current="date"]');
    focusedDay?.focus({ preventScroll: true });
  });
  calendar.querySelector("[data-date-previous]").addEventListener("click", () => moveMonth(-1));
  calendar.querySelector("[data-date-next]").addEventListener("click", () => moveMonth(1));
  calendar.querySelector("[data-date-clear]").addEventListener("click", () => chooseDate(""));
  calendar.querySelector("[data-date-today]").addEventListener("click", () => chooseDate(today()));
  grid.addEventListener("click", (event) => {
    const day = event.target.closest("[data-date]");
    if (day) chooseDate(day.dataset.date);
  });
  grid.addEventListener("keydown", (event) => {
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    const day = event.target.closest("[data-date]");
    if (!offset || !day) return;
    event.preventDefault();
    const target = new Date(`${day.dataset.date}T00:00:00Z`);
    target.setUTCDate(target.getUTCDate() + offset);
    const date = target.toISOString().slice(0, 10);
    if (target.getUTCMonth() !== month.getUTCMonth() || target.getUTCFullYear() !== month.getUTCFullYear()) {
      month = target;
      month.setUTCDate(1);
      renderMonth();
    }
    grid.querySelector(`[data-date="${date}"]`)?.focus({ preventScroll: true });
  });

  label.textContent = field.value || "全部日期";
  field.closest("label").hidden = true;
  control.hidden = false;
  return calendar;
}
const statusImage=setupStatusImages();
export { create, formatInterval, qualityBadge, routeBadge, quotaLine, setupRoundsWheel, setupHistoryCalendar };
export function galleryComponent(context){
const {pictures,removePictureButton,imageFor,detailRows,undoShelf}=context;
function setupScreenshotGallery() {
  const dialog = root.querySelector("[data-gallery]");
  const stage = dialog.querySelector("[data-gallery-images]");
  const heading = dialog.querySelector("h2");
  const closeButton = dialog.querySelector("[data-close-gallery]");
  const previous = dialog.querySelector("[data-gallery-prev]");
  const next = dialog.querySelector("[data-gallery-next]");
  const dots = dialog.querySelector("[data-gallery-dots]");
  const dotWindow = dialog.querySelector("[data-gallery-dot-window]");
  const caption = dialog.querySelector("[data-gallery-caption]");
  const empty = dialog.querySelector("[data-gallery-empty]");
  const footer = dialog.querySelector("[data-gallery-footer]");
  const glows = ["#1f91cb", "#6658dc", "#c4468b"];
  let opening;
  let slides = [];
  let index = 0;
  let removing = false;
  let handoffOffsets;
  const motion = createSnapMotion(paintMotion);
  const gestures = bindSnapGestures(stage, motion, {
    axis: "x",
    step: () => slides[index].card.offsetWidth * .92,
    bounds: () => removing || handoffOffsets ? [index, index] : [0, Math.max(0, slides.length - 1)],
    select,
    wheelTarget: dialog,
    canWheel: (event) => stage.contains(event.target) || dialog.scrollHeight <= dialog.clientHeight,
    skipPointer: (event) => Boolean(event.target.closest("[data-remove-picture], .qo-gallery-playback")),
  });

  function paintMotion(position) {
    const remaining = handoffOffsets ? clamp(index - position, 0, 1) : 0;
    for (const [order, { card, picture }] of slides.entries()) {
      const destination = order - (handoffOffsets ? index : position);
      const origin = handoffOffsets?.get(picture.id) ?? destination;
      const offset = destination + (origin - destination) * remaining;
      const distance = Math.abs(offset);
      card.toggleAttribute("data-in-view", distance < 1.9);
      if (distance >= 1.9) continue;
      const focus = Math.pow(Math.max(0, 1 - distance), 1.45);
      card.style.setProperty("--qo-slide-offset", offset.toFixed(4));
      card.style.setProperty("--qo-slide-focus", focus.toFixed(4));
      card.style.setProperty("--qo-slide-scale", (.82 + focus * .18).toFixed(4));
      card.style.zIndex = Math.round(focus * 10);
    }
    if (remaining === 0) handoffOffsets = undefined;
    const dotPosition = clamp(handoffOffsets ? index : position, 0, Math.max(0, slides.length - 1));
    const stretch = Math.sin(Math.PI * (dotPosition - Math.floor(dotPosition)));
    dots.style.setProperty("--qo-dot-index", dotPosition.toFixed(4));
    dots.style.setProperty("--qo-dot-scale", (1 + stretch * .48).toFixed(4));
  }

  function updateActiveSlide() {
    const focused = document.activeElement;
    const needsFocus = focused === previous || focused === next || stage.contains(focused);
    slides.forEach(({ card, image, peek, remove, dot, metadata }, position) => {
      const offset = position - index;
      card.toggleAttribute("data-active", offset === 0);
      card.inert = Math.abs(offset) > 1;
      if (!card.inert) image.loading = "eager";
      metadata.ariaHidden = String(offset !== 0);
      remove.hidden = offset !== 0;
      peek.hidden = Math.abs(offset) !== 1;
      if (offset === 0) dot.setAttribute("aria-current", "true");
      else dot.removeAttribute("aria-current");
    });
    const active = slides[index];
    context.activatePicture(active);
    stage.hidden = !active;
    empty.hidden = Boolean(active);
    footer.hidden = !active;
    previous.disabled = index === 0;
    next.disabled = index >= slides.length - 1;
    caption.textContent = active ? `第 ${index + 1} 张，共 ${slides.length} 张。${active.picture.date} ${active.picture.time}，${active.picture.model}` : "";
    if (active && dotWindow.clientWidth < dotWindow.scrollWidth) {
      dotWindow.scrollLeft = active.dot.offsetLeft - (dotWindow.clientWidth - active.dot.offsetWidth) / 2;
    }
    if (needsFocus && (focused.disabled || focused.hidden || focused.closest("[inert]"))) {
      (active?.dot ?? closeButton).focus({ preventScroll: true });
    }
  }

  function select(position, velocity = 0) {
    if (removing || handoffOffsets || !slides.length) return;
    gestures.clearWheel();
    const target = clamp(position, 0, slides.length - 1);
    if (index !== target) {
      index = target;
      updateActiveSlide();
    }
    motion.animateTo(index, velocity);
  }

  async function animateRemoval(button) {
    const card = button.closest(".qo-picture[data-active]");
    if (removing || handoffOffsets || !card) return false;
    if (reducedMotion.matches) return true;
    removing = true;
    gestures.clearWheel();
    motion.stop();
    stage.setAttribute("data-removing", "");
    try {
      const bounds = card.getBoundingClientRect();
      const direction = index === slides.length - 1 ? 1 : -1;
      const drift = direction * clamp(bounds.width * .34, 52, 220);
      const rotation = direction * 14;
      const rise = bounds.bottom - dialog.getBoundingClientRect().top + bounds.width * .125 + 6;
      const gravity = rise * .72;
      const launch = rise + gravity;
      const samples = 30;
      const keyframes = Array.from({ length: samples + 1 }, (_, step) => {
        const progress = step / samples;
        const horizontal = drift * progress;
        const vertical = gravity * progress ** 2 - launch * progress;
        return {
          offset: progress,
          translate: `${horizontal}px ${vertical}px`,
          rotate: `${rotation * progress}deg`,
          opacity: clamp((1 - progress) / .26, 0, 1),
        };
      });
      const exit = card.animate(keyframes, { duration: 460, fill: "forwards" });
      await exit.finished.catch(() => {});
      return true;
    } finally {
      stage.removeAttribute("data-removing");
      removing = false;
    }
  }

  function refresh({ pictureId = slides[index]?.picture.id, removedId } = {}) {
    if (!opening) return;
    gestures.clearWheel();
    const recoverFocus = stage.contains(document.activeElement) || dots.contains(document.activeElement);
    const items = pictures.get(opening.account.id) ?? [];
    const animateHandoff = items.length && removedId && removedId === slides[index]?.picture.id && !reducedMotion.matches;
    handoffOffsets = animateHandoff
      ? new Map(slides.map(({ picture }, order) => [picture.id, order - motion.position]))
      : undefined;
    const position = items.findIndex((picture) => picture.id === pictureId);
    index = position >= 0 ? position : Math.max(0, Math.min(index, items.length - 1));
    slides = items.map((picture, position) => {
      const card = create("div", "qo-picture");
      const peek = create("button", "qo-gallery-peek cursor-interaction");
      const dot = create("button", "qo-gallery-dot cursor-interaction");
      const label = `查看第 ${position + 1} 张截图，${picture.date} ${picture.time}`;
      const remove = removePictureButton(opening.account, picture);
      const image = imageFor(picture);
      image.loading = Math.abs(position - index) > 1 ? "lazy" : "eager";
      const media = create("div", "qo-picture-media");
      media.append(image, remove);
      const colorIndex = (Number(picture.id.replace("html-", "")) - 1) % glows.length;
      card.style.setProperty("--qo-capture-glow", glows[colorIndex] ?? glows[0]);
      const timestamp = create("time", "qo-picture-time", `${picture.date} ${picture.time}`);
      timestamp.dateTime = `${new Date(picture.captured_at).toISOString()}`;
      const metadata = create("div", "qo-picture-meta");
      metadata.append(timestamp, create("span", "qo-picture-model", picture.model));
      for (const control of [peek, dot]) {
        control.type = "button";
        control.setAttribute("aria-label", label);
        control.addEventListener("click", () => select(position));
      }
      peek.tabIndex = -1;
      card.append(media, metadata, peek);
      return { picture, card, image, media, peek, remove, dot, metadata };
    });
    stage.replaceChildren(...slides.map(({ card }) => card));
    dots.replaceChildren(...slides.map(({ dot }) => dot));
    motion.jumpTo(handoffOffsets ? index - 1 : index);
    updateActiveSlide();
    if (handoffOffsets) motion.animateTo(index, 0, 18);
    if (recoverFocus) (slides[index]?.remove ?? closeButton).focus({ preventScroll: true });
  }

  function open(account, pictureId, trigger) {
    opening = { account, pictureId, trigger };
    index = 0;
    heading.textContent = `${account.name} 的 HTML 检测预览`;
    refresh({ pictureId });
    dialog.append(undoShelf);
    dialog.showModal();
  }

  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    root.insertBefore(undoShelf, dialog);
    context.activatePicture(null);
    stage.replaceChildren();
    dots.replaceChildren();
    slides = [];
    handoffOffsets = undefined;
    gestures.clearWheel();
    motion.stop();
    if (opening && context.activePage === "accounts") {
      const { account, pictureId, trigger } = opening;
      const row = root.querySelector(`[data-account="${account.id}"]`);
      const exactPicture = detailRows.querySelector(`[data-open-gallery="${pictureId}"]`);
      const fallback = context.detailAccountId === account.id
        ? detailRows.querySelector("[data-open-gallery]") ?? root.querySelector("[data-close-account]")
        : row?.querySelector("[data-open-gallery]") ?? row?.querySelector('[data-manual-run="html"]');
      (trigger.isConnected ? trigger : exactPicture ?? fallback)?.focus({ preventScroll: true });
    }
    opening = undefined;
  });

  previous.addEventListener("click", () => select(index - 1));
  next.addEventListener("click", () => select(index + 1));
  dialog.addEventListener("keydown", (event) => {
    const destination = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: slides.length - 1 }[event.key];
    if (!Number.isInteger(destination)) return;
    event.preventDefault();
    select(destination);
  });
  return { open, refresh, animateRemoval, isOpenFor: (account) => dialog.open && opening?.account === account };
}
return setupScreenshotGallery();
}
