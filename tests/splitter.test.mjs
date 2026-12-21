import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY,
  NARROW_BREAKPOINT,
  MIN_LIST_WIDTH,
  KEYBOARD_STEP,
  isNarrow,
  widthLimits,
  clampListWidth,
  defaultListWidth,
  parseStoredWidth,
  resolveListWidth,
  widthFromPointer,
  setupSplitter,
} from '../skills/dsh-dispatcher/web/splitter.mjs';

function createElement({left = 0, width = 0} = {}) {
  const listeners = new Map();
  const attributes = new Map();
  const classes = new Set();
  const captures = new Set();
  const rect = {left, width, right: left + width, top: 0, height: 1, bottom: 1};
  const props = {};
  return {
    listeners,
    attributes,
    classes,
    captures,
    rect,
    props,
    released: [],
    focused: null,
    style: {
      setProperty(name, value) {
        props[name] = value;
      },
      getPropertyValue(name) {
        return props[name] ?? '';
      },
    },
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      const current = {
        type,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...event,
      };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(current);
      return current;
    },
    getBoundingClientRect() {
      return {...rect};
    },
    setRect(nextLeft, nextWidth) {
      rect.left = nextLeft;
      rect.width = nextWidth;
      rect.right = nextLeft + nextWidth;
    },
    focus(options) {
      this.focused = options;
    },
    setPointerCapture(id) {
      captures.add(id);
    },
    hasPointerCapture(id) {
      return captures.has(id);
    },
    releasePointerCapture(id) {
      captures.delete(id);
      this.released.push(id);
    },
  };
}

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createResizeObserver() {
  const instances = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnected = false;
      instances.push(this);
    }

    observe(target) {
      this.observed.push(target);
    }

    disconnect() {
      this.disconnected = true;
    }

    trigger() {
      if (!this.disconnected) this.callback([{target: this.observed[0]}], this);
    }
  }
  return {FakeResizeObserver, instances};
}

function withGlobals(values, fn) {
  const previous = new Map();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  }
  try {
    return fn();
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('width limits follow min 245 and the smaller of 48% or width minus 450', () => {
  assert.equal(widthLimits(1300).min, MIN_LIST_WIDTH);
  assert.deepEqual(widthLimits(1300), {min: 245, max: 624});
  assert.deepEqual(widthLimits(1600), {min: 245, max: 768});
  assert.deepEqual(widthLimits(1000), {min: 245, max: 480});
  assert.deepEqual(widthLimits(1200), {min: 245, max: 576});
  assert.deepEqual(widthLimits(800), {min: 245, max: 350});
  assert.deepEqual(widthLimits(865), {min: 245, max: 415});
  assert.deepEqual(widthLimits(866), {min: 245, max: 415});
  assert.deepEqual(widthLimits(867), {min: 245, max: 416});
  assert.deepEqual(widthLimits(741), {min: 245, max: 291});

  assert.deepEqual(widthLimits(740), {min: 245, max: 290});
  assert.deepEqual(widthLimits(700), {min: 245, max: 250});
  assert.deepEqual(widthLimits(600), {min: 245, max: 245});
  assert.deepEqual(widthLimits(100), {min: 245, max: 245});
  assert.deepEqual(widthLimits(0), {min: 245, max: 245});
  assert.deepEqual(widthLimits(Number.NaN), {min: 245, max: 245});

  for (const width of [0, 100, 600, 700, 740, 741, 865, 1000, 1300, 1600]) {
    const limits = widthLimits(width);
    assert(limits.min <= limits.max);
    assert(limits.max <= Math.max(MIN_LIST_WIDTH, Math.floor(width * 0.48)));
    assert(limits.max <= Math.max(MIN_LIST_WIDTH, width - 450));
  }
});

test('default width is about 27 percent clamped to 285..410 and then to limits', () => {
  assert.equal(defaultListWidth(1300), 351);
  assert.equal(defaultListWidth(1200), 324);
  assert.equal(defaultListWidth(1100), 297);
  assert.equal(defaultListWidth(1000), 285);
  assert.equal(defaultListWidth(1600), 410);
  assert.equal(defaultListWidth(2000), 410);

  assert.equal(defaultListWidth(800), 285);
  assert.equal(defaultListWidth(741), 285);
  assert.equal(defaultListWidth(740), 285);
  assert.equal(defaultListWidth(700), 250);
  assert.equal(defaultListWidth(600), 245);
  assert.equal(defaultListWidth(0), 245);

  for (const width of [600, 700, 740, 741, 800, 1000, 1300, 1600, 2000]) {
    const limits = widthLimits(width);
    const value = defaultListWidth(width);
    assert(value >= limits.min && value <= limits.max);
    assert(value >= 285 && value <= 410 || width <= 700);
  }
});

test('clampListWidth rounds and respects bounds and invalid input', () => {
  assert.equal(clampListWidth(100, 1300), 245);
  assert.equal(clampListWidth(245, 1300), 245);
  assert.equal(clampListWidth(350.4, 1300), 350);
  assert.equal(clampListWidth(350.5, 1300), 351);
  assert.equal(clampListWidth(623.6, 1300), 624);
  assert.equal(clampListWidth(9999, 1300), 624);
  assert.equal(clampListWidth(9999, 800), 350);
  assert.equal(clampListWidth(Number.NaN, 1300), 245);
  assert.equal(clampListWidth(Infinity, 1300), 245);
});

test('isNarrow uses the 740px CSS breakpoint', () => {
  assert.equal(NARROW_BREAKPOINT, 740);
  assert.equal(isNarrow(320), true);
  assert.equal(isNarrow(740), true);
  assert.equal(isNarrow(741), false);
  assert.equal(isNarrow(1300), false);
  assert.equal(isNarrow(Number.NaN), false);
});

test('parseStoredWidth accepts CSS pixel values and rejects invalid data', () => {
  assert.equal(parseStoredWidth('350'), 350);
  assert.equal(parseStoredWidth('350px'), 350);
  assert.equal(parseStoredWidth(' 350.5 PX '), 350.5);
  assert.equal(parseStoredWidth(420), 420);
  assert.equal(parseStoredWidth('0'), null);
  assert.equal(parseStoredWidth('-10'), null);
  assert.equal(parseStoredWidth('abc'), null);
  assert.equal(parseStoredWidth('350px extra'), null);
  assert.equal(parseStoredWidth('Infinity'), null);
  assert.equal(parseStoredWidth(''), null);
  assert.equal(parseStoredWidth('   '), null);
  assert.equal(parseStoredWidth(null), null);
  assert.equal(parseStoredWidth(undefined), null);
  assert.equal(parseStoredWidth(0), null);
  assert.equal(parseStoredWidth(Number.NaN), null);
  assert.equal(parseStoredWidth({}), null);
});

test('resolveListWidth restores preferences, falls back to default and clamps narrow values', () => {
  assert.deepEqual(resolveListWidth(1300, null), {
    width: 351,
    min: 245,
    max: 624,
    defaultWidth: 351,
    narrow: false,
  });
  assert.equal(resolveListWidth(1300, '300').width, 300);
  assert.equal(resolveListWidth(1300, '300px').width, 300);
  assert.equal(resolveListWidth(1300, 350).width, 350);
  assert.equal(resolveListWidth(1300, '9999').width, 624);
  assert.equal(resolveListWidth(1300, 'bad').width, 351);
  assert.equal(resolveListWidth(1300, '-5').width, 351);
  assert.equal(resolveListWidth(800, '350').width, 350);
  assert.equal(resolveListWidth(800, '500').width, 350);

  const narrow = resolveListWidth(740, '350');
  assert.equal(narrow.width, 290);
  assert.equal(narrow.narrow, true);
  assert.equal(narrow.defaultWidth, 285);
  assert.equal(resolveListWidth(700, '350').width, 250);
  assert.equal(resolveListWidth(741, '350').narrow, false);
});

test('widthFromPointer maps client X to a clamped list width', () => {
  assert.equal(widthFromPointer(500, 100, 1300), 400);
  assert.equal(widthFromPointer(50, 100, 1300), 245);
  assert.equal(widthFromPointer(1400, 100, 1300), 624);
  assert.equal(widthFromPointer(450, 100, 800), 350);
  assert.equal(widthFromPointer(Number.NaN, 100, 1300), 351);
  assert.equal(widthFromPointer(500, Number.NaN, 1300), 351);
});

test('setupSplitter applies default width and ARIA bounds on initialization', () => {
  const storage = createStorage();
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    assert.equal(layout.props['--list-width'], '351px');
    assert.equal(handle.getAttribute('aria-valuemin'), '245');
    assert.equal(handle.getAttribute('aria-valuemax'), '624');
    assert.equal(handle.getAttribute('aria-valuenow'), '351');
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(instances.length, 1);
    assert.deepEqual(instances[0].observed, [layout]);
    assert.equal(typeof api.destroy, 'function');
    assert.equal(typeof api.refresh, 'function');
    api.destroy();
  });
});

test('setupSplitter restores a valid stored preference and tolerates invalid values', () => {
  const {FakeResizeObserver} = createResizeObserver();
  for (const [stored, expected] of [
    ['360', '360px'],
    ['370px', '370px'],
    [' 410 px ', '410px'],
    ['9999', '624px'],
    ['bad', '351px'],
    ['-20', '351px'],
  ]) {
    const storage = createStorage({[STORAGE_KEY]: stored});
    withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
      const layout = createElement({width: 1300});
      const handle = createElement();
      const api = setupSplitter(layout, handle);
      assert.equal(layout.props['--list-width'], expected);
      assert.equal(handle.getAttribute('aria-valuenow'), expected.replace('px', ''));
      assert.equal(storage.getItem(STORAGE_KEY), stored);
      api.destroy();
    });
  }
});

test('pointer drag uses capture, adds resizing and persists CSS pixels on release', () => {
  const storage = createStorage();
  const {FakeResizeObserver} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({left: 100, width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    handle.dispatch('pointerdown', {pointerId: 7, button: 0, isPrimary: true, clientX: 451});
    assert.equal(layout.classes.has('resizing'), true);
    assert.equal(handle.captures.has(7), true);
    assert.equal(handle.focused?.preventScroll, true);

    handle.dispatch('pointermove', {pointerId: 8, clientX: 900});
    assert.equal(layout.props['--list-width'], '351px');

    handle.dispatch('pointermove', {pointerId: 7, clientX: 500});
    assert.equal(layout.props['--list-width'], '400px');
    assert.equal(handle.getAttribute('aria-valuenow'), '400');
    assert.equal(storage.getItem(STORAGE_KEY), null);

    const up = handle.dispatch('pointerup', {pointerId: 7, clientX: 520});
    assert.equal(up.defaultPrevented, true);
    assert.equal(layout.props['--list-width'], '420px');
    assert.equal(handle.getAttribute('aria-valuenow'), '420');
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(handle.captures.has(7), false);
    assert.equal(storage.getItem(STORAGE_KEY), '420');

    handle.dispatch('pointermove', {pointerId: 7, clientX: 900});
    assert.equal(layout.props['--list-width'], '420px');
    api.destroy();
  });
});

test('pointer drag ignores non-primary buttons and a click without movement does not persist', () => {
  const storage = createStorage();
  const {FakeResizeObserver} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({left: 0, width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    handle.dispatch('pointerdown', {pointerId: 1, button: 2, isPrimary: true, clientX: 351});
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(handle.captures.size, 0);

    handle.dispatch('pointerdown', {pointerId: 1, button: 0, isPrimary: false, clientX: 351});
    assert.equal(layout.classes.has('resizing'), false);

    handle.dispatch('pointerdown', {pointerId: 2, button: 0, isPrimary: true, clientX: 356});
    assert.equal(layout.classes.has('resizing'), true);
    handle.dispatch('pointerup', {pointerId: 2, clientX: 356});
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(storage.getItem(STORAGE_KEY), null);
    assert.equal(layout.props['--list-width'], '351px');
    api.destroy();
  });
});

test('pointercancel reverts the drag, cleans up capture and leaves storage untouched', () => {
  const storage = createStorage({[STORAGE_KEY]: '360'});
  const {FakeResizeObserver} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({left: 100, width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    handle.dispatch('pointerdown', {pointerId: 3, button: 0, clientX: 460});
    handle.dispatch('pointermove', {pointerId: 3, clientX: 500});
    assert.equal(layout.props['--list-width'], '400px');

    handle.dispatch('pointercancel', {pointerId: 3});
    assert.equal(layout.props['--list-width'], '360px');
    assert.equal(handle.getAttribute('aria-valuenow'), '360');
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(handle.captures.has(3), false);
    assert.equal(storage.getItem(STORAGE_KEY), '360');
    api.destroy();
  });
});

test('lostpointercapture cleans up, keeps the dragged width and ignores later moves', () => {
  const storage = createStorage({[STORAGE_KEY]: '360'});
  const {FakeResizeObserver} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({left: 100, width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    handle.dispatch('pointerdown', {pointerId: 4, button: 0, clientX: 460});
    handle.dispatch('pointermove', {pointerId: 4, clientX: 480});
    assert.equal(layout.props['--list-width'], '380px');

    handle.dispatch('lostpointercapture', {pointerId: 4});
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(layout.props['--list-width'], '380px');
    assert.equal(storage.getItem(STORAGE_KEY), '380');

    handle.dispatch('pointermove', {pointerId: 4, clientX: 600});
    assert.equal(layout.props['--list-width'], '380px');
    api.destroy();
  });
});

test('keyboard arrows step, Home and End jump to current limits and persist', () => {
  const storage = createStorage({[STORAGE_KEY]: '360'});
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    const right = handle.dispatch('keydown', {key: 'ArrowRight'});
    assert.equal(right.defaultPrevented, true);
    assert.equal(layout.props['--list-width'], `${360 + KEYBOARD_STEP}px`);
    assert.equal(storage.getItem(STORAGE_KEY), String(360 + KEYBOARD_STEP));
    assert.equal(handle.getAttribute('aria-valuenow'), String(360 + KEYBOARD_STEP));

    handle.dispatch('keydown', {key: 'ArrowLeft'});
    assert.equal(layout.props['--list-width'], '360px');
    assert.equal(storage.getItem(STORAGE_KEY), '360');

    handle.dispatch('keydown', {key: 'Home'});
    assert.equal(layout.props['--list-width'], '245px');
    assert.equal(handle.getAttribute('aria-valuenow'), '245');
    assert.equal(storage.getItem(STORAGE_KEY), '245');

    handle.dispatch('keydown', {key: 'ArrowLeft'});
    assert.equal(layout.props['--list-width'], '245px');
    assert.equal(storage.getItem(STORAGE_KEY), '245');

    handle.dispatch('keydown', {key: 'End'});
    assert.equal(layout.props['--list-width'], '624px');
    assert.equal(handle.getAttribute('aria-valuemax'), '624');
    assert.equal(storage.getItem(STORAGE_KEY), '624');

    handle.dispatch('keydown', {key: 'ArrowRight'});
    assert.equal(layout.props['--list-width'], '624px');

    layout.setRect(0, 800);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '350px');
    assert.equal(handle.getAttribute('aria-valuemax'), '350');
    handle.dispatch('keydown', {key: 'End'});
    assert.equal(layout.props['--list-width'], '350px');
    assert.equal(storage.getItem(STORAGE_KEY), '350');

    const ignored = handle.dispatch('keydown', {key: 'ArrowRight'});
    assert.equal(layout.props['--list-width'], '350px');
    const unknown = handle.dispatch('keydown', {key: 'PageUp'});
    assert.equal(unknown.defaultPrevented, undefined);
    handle.dispatch('keydown', {key: 'Home', ctrlKey: true});
    assert.equal(layout.props['--list-width'], '350px');
    assert.equal(ignored.defaultPrevented, true);
    api.destroy();
  });
});

test('double click restores the default, clears storage and adapts to later containers', () => {
  const storage = createStorage({[STORAGE_KEY]: '400'});
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '400px');

    const reset = handle.dispatch('dblclick');
    assert.equal(reset.defaultPrevented, true);
    assert.equal(layout.props['--list-width'], '351px');
    assert.equal(handle.getAttribute('aria-valuenow'), '351');
    assert.equal(storage.getItem(STORAGE_KEY), null);

    layout.setRect(0, 1000);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '285px');
    assert.equal(storage.getItem(STORAGE_KEY), null);
    api.destroy();
  });
});

test('ResizeObserver clamps with the container without overwriting the user preference', () => {
  const storage = createStorage({[STORAGE_KEY]: '500'});
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '500px');

    layout.setRect(0, 800);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '350px');
    assert.equal(handle.getAttribute('aria-valuemin'), '245');
    assert.equal(handle.getAttribute('aria-valuemax'), '350');
    assert.equal(handle.getAttribute('aria-valuenow'), '350');
    assert.equal(storage.getItem(STORAGE_KEY), '500');

    layout.setRect(0, 1600);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '500px');
    assert.equal(handle.getAttribute('aria-valuemax'), '768');
    assert.equal(handle.getAttribute('aria-valuenow'), '500');
    assert.equal(storage.getItem(STORAGE_KEY), '500');
    api.destroy();
  });
});

test('default width adapts to container changes and is not written to storage', () => {
  const storage = createStorage();
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '351px');

    layout.setRect(0, 1600);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '410px');

    layout.setRect(0, 1000);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '285px');
    assert.equal(storage.getItem(STORAGE_KEY), null);
    api.destroy();
  });
});

test('narrow containers clamp visually but never overwrite the stored preference', () => {
  const storage = createStorage({[STORAGE_KEY]: '350'});
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '350px');

    layout.setRect(0, 700);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '250px');
    assert.equal(handle.getAttribute('aria-valuemax'), '250');
    assert.equal(handle.getAttribute('aria-valuenow'), '250');
    assert.equal(storage.getItem(STORAGE_KEY), '350');

    layout.setRect(0, 1300);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '350px');
    assert.equal(storage.getItem(STORAGE_KEY), '350');
    api.destroy();
  });
});

test('narrow viewport ignores interactions so persisted preference stays intact', () => {
  const storage = createStorage({[STORAGE_KEY]: '360'});
  const {FakeResizeObserver} = createResizeObserver();
  const matchMedia = query => ({matches: query === '(max-width: 740px)'});
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver, matchMedia}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '360px');

    const key = handle.dispatch('keydown', {key: 'Home'});
    assert.equal(key.defaultPrevented, undefined);
    handle.dispatch('dblclick');
    handle.dispatch('pointerdown', {pointerId: 1, button: 0, clientX: 460});
    handle.dispatch('pointermove', {pointerId: 1, clientX: 600});
    handle.dispatch('pointerup', {pointerId: 1, clientX: 600});

    assert.equal(layout.props['--list-width'], '360px');
    assert.equal(storage.getItem(STORAGE_KEY), '360');
    assert.equal(layout.classes.has('resizing'), false);
    assert.equal(handle.captures.size, 0);
    api.destroy();
  });
});

test('storage failures are tolerated for read, write and remove', () => {
  const broken = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('quota');
    },
  };
  const {FakeResizeObserver} = createResizeObserver();
  withGlobals({localStorage: broken, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    assert.equal(layout.props['--list-width'], '351px');

    handle.dispatch('keydown', {key: 'ArrowRight'});
    assert.equal(layout.props['--list-width'], `${351 + KEYBOARD_STEP}px`);
    handle.dispatch('dblclick');
    assert.equal(layout.props['--list-width'], '351px');
    api.destroy();
  });

  withGlobals({localStorage: undefined, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);
    handle.dispatch('keydown', {key: 'End'});
    assert.equal(layout.props['--list-width'], '624px');
    api.destroy();
  });
});

test('destroy removes listeners and disconnects ResizeObserver', () => {
  const storage = createStorage({[STORAGE_KEY]: '360'});
  const {FakeResizeObserver, instances} = createResizeObserver();
  withGlobals({localStorage: storage, ResizeObserver: FakeResizeObserver}, () => {
    const layout = createElement({width: 1300});
    const handle = createElement();
    const api = setupSplitter(layout, handle);

    api.destroy();
    assert.equal(instances[0].disconnected, true);
    for (const type of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
      'lostpointercapture',
      'dblclick',
      'keydown',
    ]) {
      assert.equal(handle.listeners.get(type)?.size ?? 0, 0);
    }

    handle.dispatch('keydown', {key: 'Home'});
    layout.setRect(0, 800);
    instances[0].trigger();
    assert.equal(layout.props['--list-width'], '360px');
    assert.equal(storage.getItem(STORAGE_KEY), '360');
  });
});
