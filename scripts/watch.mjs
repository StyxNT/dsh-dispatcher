import fs from 'node:fs';

const RELEVANT_FILENAMES = new Set(['state.json', 'running.lock', 'cancel']);
const COALESCE_MS = 25;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 1_000;

function createAbortError() {
  return new DOMException('The operation was aborted', 'AbortError');
}

function getAbortReason(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
  return createAbortError();
}

function isRelevantFilename(filename) {
  if (filename == null) return true;
  const name = Buffer.isBuffer(filename) ? filename.toString('utf8') : String(filename);
  return name === '' || RELEVANT_FILENAMES.has(name);
}

export async function watchUntil(
  dirs,
  probe,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pollMs = DEFAULT_POLL_MS,
    signal,
    watch = fs.watch,
  } = {},
) {
  if (signal?.aborted) throw getAbortReason(signal);

  const immediate = probe();
  if (signal?.aborted) throw getAbortReason(signal);
  if (immediate !== null) return immediate;
  if (!(timeoutMs > 0)) return null;

  return await new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer = null;
    let timeoutTimer = null;
    let coalesceTimer = null;
    const watchers = new Set();

    const cleanup = () => {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
        coalesceTimer = null;
      }

      signal?.removeEventListener?.('abort', abortListener);

      for (const watcher of watchers) {
        try {
          watcher.close?.();
        } catch {
          // Cleanup is best-effort; the wait has already settled.
        }
      }
      watchers.clear();
    };

    const settle = (outcome, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (outcome === 'resolve') resolve(value);
      else reject(value);
    };

    const runProbe = () => {
      if (settled) return;
      let result;
      try {
        result = probe();
      } catch (error) {
        settle('reject', error);
        return;
      }
      if (settled) return;
      if (result !== null) settle('resolve', result);
    };

    const scheduleProbe = () => {
      if (settled || coalesceTimer !== null) return;
      coalesceTimer = setTimeout(() => {
        coalesceTimer = null;
        runProbe();
      }, COALESCE_MS);
    };

    const onFileEvent = (_eventType, filename) => {
      if (settled || !isRelevantFilename(filename)) return;
      scheduleProbe();
    };

    const onWatcherError = (watcher) => {
      if (settled || !watchers.delete(watcher)) return;
      try {
        watcher.close?.();
      } catch {
        // Polling remains active after a watcher failure.
      }
    };

    const abortListener = () => {
      settle('reject', getAbortReason(signal));
    };

    signal?.addEventListener?.('abort', abortListener, { once: true });

    for (const dir of dirs) {
      if (settled) break;
      let watcher;
      try {
        watcher = watch(dir, onFileEvent);
        if (!watcher) continue;
        if (settled) {
          try {
            watcher.close?.();
          } catch {
            // Ignore cleanup failures after an abort during registration.
          }
          break;
        }
        watchers.add(watcher);
        watcher.on?.('error', () => onWatcherError(watcher));
      } catch {
        if (watcher && watchers.delete(watcher)) {
          try {
            watcher.close?.();
          } catch {
            // Polling remains active after a watcher failure.
          }
        }
      }
    }

    // Recheck after registration to cover changes made before watchers were active.
    runProbe();
    if (settled) return;

    pollTimer = setInterval(runProbe, pollMs);
    timeoutTimer = setTimeout(() => {
      timeoutTimer = null;
      if (settled) return;
      runProbe();
      if (!settled) settle('resolve', null);
    }, timeoutMs);
  });
}
