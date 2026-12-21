// Resizable inbox list splitter. No dependencies, no DOM access at module load.

export const STORAGE_KEY = 'dispatch.listWidth';
export const NARROW_BREAKPOINT = 740;
export const MIN_LIST_WIDTH = 245;
export const MIN_DETAIL_WIDTH = 450;
export const DEFAULT_RATIO = 0.27;
export const DEFAULT_MIN_WIDTH = 285;
export const DEFAULT_MAX_WIDTH = 410;
export const MAX_RATIO = 0.48;
export const KEYBOARD_STEP = 16;

export function isNarrow(viewportWidth) {
  const width = Number(viewportWidth);
  return Number.isFinite(width) && width <= NARROW_BREAKPOINT;
}

export function widthLimits(containerWidth) {
  const width = Number(containerWidth);
  if (!Number.isFinite(width) || width <= 0) {
    return {min: MIN_LIST_WIDTH, max: MIN_LIST_WIDTH};
  }
  const max = Math.max(
    MIN_LIST_WIDTH,
    Math.floor(Math.min(width * MAX_RATIO, width - MIN_DETAIL_WIDTH)),
  );
  return {min: MIN_LIST_WIDTH, max};
}

export function clampListWidth(width, containerWidth) {
  const {min, max} = widthLimits(containerWidth);
  const value = Number(width);
  if (!Number.isFinite(value)) return min;
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function defaultListWidth(containerWidth) {
  const width = Number(containerWidth);
  const raw = Number.isFinite(width) && width > 0 ? width * DEFAULT_RATIO : DEFAULT_MIN_WIDTH;
  const preferred = Math.min(
    DEFAULT_MAX_WIDTH,
    Math.max(DEFAULT_MIN_WIDTH, Math.round(raw)),
  );
  return clampListWidth(preferred, containerWidth);
}

export function parseStoredWidth(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:px)?\s*$/i.exec(raw);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function resolveListWidth(containerWidth, storedWidth) {
  const {min, max} = widthLimits(containerWidth);
  const fallback = defaultListWidth(containerWidth);
  const parsed = typeof storedWidth === 'number'
    ? (Number.isFinite(storedWidth) && storedWidth > 0 ? storedWidth : null)
    : parseStoredWidth(storedWidth);
  const width = parsed == null ? fallback : clampListWidth(parsed, containerWidth);
  return {
    width,
    min,
    max,
    defaultWidth: fallback,
    narrow: isNarrow(containerWidth),
  };
}

export function widthFromPointer(clientX, layoutLeft, containerWidth) {
  const x = Number(clientX);
  const left = Number(layoutLeft);
  if (!Number.isFinite(x) || !Number.isFinite(left)) {
    return defaultListWidth(containerWidth);
  }
  return clampListWidth(x - left, containerWidth);
}

// Persist only explicit choices. Resizing the window must not erase the preferred width.
export function setupSplitter(layout, handle) {
  let preferred = null, drag = null;
  try { preferred = parseStoredWidth(globalThis.localStorage?.getItem(STORAGE_KEY)); }
  catch { /* Storage may be disabled. */ }

  const narrow = () => globalThis.matchMedia?.('(max-width: 740px)').matches ?? isNarrow(globalThis.innerWidth);
  function render() {
    const {width, min, max} = resolveListWidth(layout.getBoundingClientRect().width, drag?.width ?? preferred);
    layout.style.setProperty('--list-width', width + 'px');
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', width);
    handle.setAttribute('aria-valuetext', width + ' 像素');
    return width;
  }
  function save(value) {
    preferred = value;
    try {
      if (value == null) globalThis.localStorage?.removeItem(STORAGE_KEY);
      else globalThis.localStorage?.setItem(STORAGE_KEY, String(value));
    } catch { /* Keep the session preference in memory. */ }
    render();
  }
  function start(e) {
    if (drag || e.isPrimary === false || e.button !== 0 || narrow()) return;
    handle.setPointerCapture(e.pointerId);
    const width = render();
    // Measure the delta from the actual grab point, not the edge of the handle.
    drag = {id: e.pointerId, origin: e.clientX - width, start: width, width};
    layout.classList.add('resizing');
    handle.focus({preventScroll: true});
    e.preventDefault();
  }
  function move(e) {
    if (!drag || e.pointerId !== drag.id || !Number.isFinite(e.clientX)) return;
    drag.width = widthFromPointer(e.clientX, drag.origin, layout.getBoundingClientRect().width);
    render();
    e.preventDefault();
  }
  function finish(e) {
    if (!drag || drag.id !== e.pointerId) return;
    if (e.type === 'pointerup') move(e);
    const {id, start, width} = drag;
    drag = null;
    layout.classList.remove('resizing');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (e.type !== 'pointercancel' && !narrow() && start !== width) save(width);
    else render();
  }
  function reset(e) {
    if (narrow()) return;
    e.preventDefault();
    save(null);
  }
  function keydown(e) {
    if (drag || narrow() || e.altKey || e.ctrlKey || e.metaKey) return;
    const container = layout.getBoundingClientRect().width;
    const {min, max, width} = resolveListWidth(container, preferred);
    const steps = {Home:min, End:max, ArrowLeft:width-KEYBOARD_STEP, ArrowRight:width+KEYBOARD_STEP};
    if (!Object.hasOwn(steps, e.key)) return;
    e.preventDefault();
    save(clampListWidth(steps[e.key], container));
  }
  const events = {pointerdown:start, pointermove:move, pointerup:finish, pointercancel:finish,
    lostpointercapture:finish, dblclick:reset, keydown};
  for (const [type, fn] of Object.entries(events)) handle.addEventListener(type, fn);
  const observer = new ResizeObserver(render);
  observer.observe(layout);
  render();
  return {
    refresh: render,
    destroy() {
      observer.disconnect();
      for (const [type, fn] of Object.entries(events)) handle.removeEventListener(type, fn);
      if (drag) finish({type:'pointercancel', pointerId:drag.id});
    },
  };
}
