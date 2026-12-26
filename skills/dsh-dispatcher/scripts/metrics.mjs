// Pure cross-round summary for the dashboard. No I/O and no dependencies.

const KNOWN_ROLES = ['investigate', 'review', 'implement', 'test'];

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value : null;
}

function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function addKnown(total, value) {
  return value === null ? total : total === null ? value : total + value;
}

function interval(round, clock) {
  const start = parseTime(round.started);
  if (start === null) return null;
  let end = parseTime(round.finished);
  if (end === null) {
    if (round.status !== 'running' || clock === null) return null;
    end = clock;
  }
  return [start, Math.max(start, end)];
}

/**
 * Summarize completed and running job rounds of one main task.
 * Missing or invalid per-round values are skipped; aggregates with no known
 * value are null rather than zero. Only whitelisted roles appear in byRole.
 */
export function summarize(rounds, now = Date.now()) {
  const list = Array.isArray(rounds) ? rounds.filter(isRecord) : [];
  const clock = nonNegative(now);

  let tasks = 0;
  let accepted = 0, failureAccepted = 0;
  let running = 0;
  let revisions = 0;
  let firstAccepted = 0;
  let firstReviewed = 0;
  let tokens = null;
  let tokenRounds = 0;
  let reviewTokens = null;
  let cacheRead = null;
  let cacheInput = null;
  let input = null;
  let output = null;
  let approvalWaitMs = null;

  const latest = new Map();
  const first = new Map();
  const roleStats = new Map();
  const intervals = [];

  for (const round of list) {
    const roundTokens = tokenCount(round.tokens);
    if (roundTokens !== null) {
      tokens = addKnown(tokens, roundTokens);
      tokenRounds++;
    }
    reviewTokens = addKnown(reviewTokens, tokenCount(round.reviewTokens));
    approvalWaitMs = addKnown(approvalWaitMs, nonNegative(round.approvalWaitMs));

    if (isRecord(round.usage)) {
      cacheRead = addKnown(cacheRead, nonNegative(round.usage.cacheRead));
      cacheInput = addKnown(cacheInput, nonNegative(round.usage.cacheInput));
      input = addKnown(input, nonNegative(round.usage.input));
      output = addKnown(output, nonNegative(round.usage.output));
    }

    if (['reported','failed'].includes(round.status) && round.review === 'revise') revisions++;

    const intervalOfRound = interval(round, clock);
    if (intervalOfRound) intervals.push(intervalOfRound);

    if (KNOWN_ROLES.includes(round.role)) {
      let stat = roleStats.get(round.role);
      if (!stat) {
        stat = { rounds: 0, tokens: null };
        roleStats.set(round.role, stat);
      }
      stat.rounds++;
      stat.tokens = addKnown(stat.tokens, roundTokens);
    }

    if (typeof round.id !== 'string' || !round.id) continue;
    const attempt = Number.isSafeInteger(round.attempt) && round.attempt > 0
      ? round.attempt : 1;
    const current = latest.get(round.id);
    if (!current || attempt > current.attempt) latest.set(round.id, { attempt, round });
    if (attempt === 1 && !first.has(round.id)) first.set(round.id, round);
  }

  tasks = latest.size;
  for (const { round } of latest.values()) {
    if (['reported','failed'].includes(round.status) && round.review === 'accept') {
      accepted++;
      if (round.status === 'failed') failureAccepted++;
    }
    if (round.status === 'running') running++;
  }
  for (const round of first.values()) {
    // A later manual resolution does not turn a failed run into a first-pass success.
    if (round.status !== 'reported') continue;
    if (round.review === 'accept') firstAccepted++;
    if (round.review === 'accept' || round.review === 'revise') firstReviewed++;
  }

  let elapsedMs = null;
  let overlapMs = null;
  if (intervals.length) {
    let minStart = Infinity;
    let maxEnd = -Infinity;
    let total = 0;
    for (const [start, end] of intervals) {
      minStart = Math.min(minStart, start);
      maxEnd = Math.max(maxEnd, end);
      total += end - start;
    }
    const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let union = 0;
    let [segmentStart, segmentEnd] = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      const [start, end] = sorted[i];
      if (start > segmentEnd) {
        union += segmentEnd - segmentStart;
        segmentStart = start;
        segmentEnd = end;
      } else if (end > segmentEnd) {
        segmentEnd = end;
      }
    }
    union += segmentEnd - segmentStart;
    elapsedMs = maxEnd - minStart;
    overlapMs = Math.max(0, total - union);
  }

  const byRole = {};
  for (const role of KNOWN_ROLES) {
    const stat = roleStats.get(role);
    if (stat) byRole[role] = { rounds: stat.rounds, tokens: stat.tokens };
  }

  return {
    tasks,
    rounds: list.length,
    accepted,
    failureAccepted,
    running,
    revisions,
    firstAccepted,
    firstReviewed,
    tokens,
    tokenRounds,
    reviewTokens,
    cacheRead,
    cacheInput,
    input,
    output,
    elapsedMs,
    overlapMs,
    approvalWaitMs,
    byRole
  };
}
