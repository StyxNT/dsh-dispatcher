// Pure, dependency-free accumulation of per-step DSH usage data.

function readCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value : null;
}

function sum(previous, value) {
  return previous === null ? value : previous + value;
}

/**
 * Fold one DSH usage step into the aggregate produced by the previous call.
 * Counts must be non-negative safe integers; missing or invalid counts are unknown.
 * Returns a new object with exactly: input, output, cacheRead, cacheInput,
 * timedOutput, elapsedMs and context.
 */
export function addUsage(previous, usage, elapsedMs) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const step = usage && typeof usage === 'object' ? usage : {};
  const prior = key => prev[key] ?? null;

  const inputTokens = readCount(step.inputTokens);
  const outputTokens = readCount(step.outputTokens);
  const cacheReadTokens = readCount(step.cacheReadTokens);
  const cacheWriteTokens = readCount(step.cacheWriteTokens);

  // Full input is known when raw input is known; missing cache fields add zero.
  const fullInput = inputTokens === null
    ? null
    : inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const hasCacheRead = cacheReadTokens !== null && fullInput !== null;
  const hasTiming = outputTokens !== null && typeof elapsedMs === 'number' &&
    Number.isFinite(elapsedMs) && elapsedMs > 0;

  return {
    input: fullInput === null ? prior('input') : sum(prior('input'), fullInput),
    output: outputTokens === null ? prior('output') : sum(prior('output'), outputTokens),
    cacheRead: hasCacheRead ? sum(prior('cacheRead'), cacheReadTokens) : prior('cacheRead'),
    cacheInput: hasCacheRead ? sum(prior('cacheInput'), fullInput) : prior('cacheInput'),
    timedOutput: hasTiming ? sum(prior('timedOutput'), outputTokens) : prior('timedOutput'),
    elapsedMs: hasTiming ? sum(prior('elapsedMs'), elapsedMs) : prior('elapsedMs'),
    context: fullInput !== null && outputTokens !== null ? fullInput + outputTokens : null
  };
}
