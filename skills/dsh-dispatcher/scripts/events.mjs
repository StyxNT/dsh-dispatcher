import { isAbsolute, relative, resolve } from 'node:path';
import { addUsage } from './usage.mjs';

const MAX_EVENTS = 160;
const HIDDEN = '[hidden]';
const UNKNOWN_TOOL = 'tool';
const UNKNOWN_COMMAND = 'command';

const trackers = new WeakMap();

const PROGRAMS = new Set([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno',
  'git', 'rg', 'grep', 'ls', 'cat', 'head', 'tail', 'wc', 'find',
  'echo', 'pwd', 'python', 'python3', 'py', 'pip', 'pip3', 'pytest',
  'uv', 'ruff', 'mypy', 'cargo', 'rustc', 'go', 'dotnet', 'tsc',
  'eslint', 'prettier', 'vitest', 'jest', 'mocha', 'pwsh', 'bash',
  'sh', 'zsh', 'make', 'cmake'
]);

const NODE_SUBS = new Set([
  'test', 't', 'start', 'run', 'run-script', 'install', 'i', 'ci',
  'add', 'remove', 'rm', 'list', 'ls', 'why', 'info', 'audit',
  'outdated', 'pack', 'publish', 'version', 'help', 'config', 'exec',
  'dlx', 'create', 'init', 'update', 'up', 'build', 'lint', 'check',
  'format', 'dev'
]);

const SUBS = new Map([
  ['npm', NODE_SUBS], ['pnpm', NODE_SUBS], ['yarn', NODE_SUBS], ['bun', NODE_SUBS],
  ['npx', new Set(['tsc', 'eslint', 'prettier', 'vitest', 'jest', 'mocha',
    'vite', 'next', 'playwright', 'tsx'])],
  ['git', new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files',
    'ls-tree', 'branch', 'checkout', 'switch', 'restore', 'add', 'commit',
    'reset', 'clean', 'stash', 'tag', 'remote', 'fetch', 'pull', 'push',
    'init', 'clone', 'worktree', 'apply', 'rm', 'mv', 'merge', 'rebase',
    'cherry-pick', 'blame', 'grep', 'describe', 'config', 'version', 'help'])],
  ['pip', new Set(['install', 'list', 'show', 'freeze', 'check', 'download',
    'wheel', 'uninstall', 'version', 'help'])],
  ['pip3', new Set(['install', 'list', 'show', 'freeze', 'check', 'download',
    'wheel', 'uninstall', 'version', 'help'])],
  ['cargo', new Set(['test', 'build', 'check', 'run', 'clippy', 'fmt', 'bench',
    'doc', 'metadata', 'tree', 'version', 'help', 'new', 'init', 'add',
    'update', 'clean'])],
  ['go', new Set(['test', 'build', 'run', 'vet', 'fmt', 'mod', 'env', 'list',
    'version', 'get', 'install', 'work'])],
  ['dotnet', new Set(['test', 'build', 'restore', 'run', 'publish', 'clean',
    'format', 'version', 'help'])],
  ['uv', new Set(['run', 'sync', 'add', 'remove', 'pip', 'tool', 'venv', 'version', 'help'])],
  ['make', new Set()]
]);

const SCRIPTS = new Set([
  'test', 'build', 'lint', 'check', 'typecheck', 'format', 'coverage',
  'dev', 'start', 'clean'
]);

const SAFE_FLAGS = new Set([
  '-h', '--help', '-v', '--version', '--verbose', '-q', '--quiet',
  '--json', '--no-color', '--color', '--watch', '--test', '--test-only',
  '--check', '--dry-run', '--short', '--stat', '--name-only',
  '--name-status', '--cached', '--staged', '--no-renames', '--no-pager',
  '--oneline', '--all', '--decorate', '--no-decorate', '--graph',
  '--porcelain', '--branch', '--untracked-files', '--full-index',
  '--binary', '--find-renames', '--no-ext-diff', '--no-textconv',
  '--silent', '-s', '--if-present', '--recursive', '--workspaces',
  '--release', '--workspace', '--all-targets', '--all-features',
  '--features', '--offline', '--locked', '--frozen', '--no-restore',
  '--no-build', '--nologo', '--noemit', '--strict', '--pretty', '--fix',
  '--coverage', '--bail', '--runinband', '--passwithnotests',
  '--detectopenhandles', '--forceexit', '--ci', '--race', '--files',
  '--hidden', '--no-ignore', '--lf', '--ff', '--co', '--collect-only',
  '--exitfirst', '-n', '-r', '-R', '-i', '-l', '-L', '-w', '-x', '-o',
  '-a', '-A', '-1', '-rn', '-rni', '-rnw', '-la', '-al', '-in', '-il',
  '-noprofile', '-noninteractive', '-nologo', '-noexit'
].map(flag => flag.toLowerCase()));

const SENSITIVE_PARTS = new Set([
  '.git', '.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.config'
]);
const SENSITIVE_NAME = /^(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.yarnrc(?:\..*)?|\.pypirc|\.netrc|\.git-credentials|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|known_hosts|authorized_keys|credentials?|secrets?|passwords?|tokens?)(?:\..*)?$/i;
const SENSITIVE_EXT = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|gpg|asc|ppk)$/i;
const SENSITIVE_WORD = /(?:^|[._-])(?:secrets?|credentials?|passwords?|passwd|tokens?|api[_-]?key|private[_-]?key)(?:$|[._-])/i;

function safeTool(tool) {
  return typeof tool === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(tool)
    ? tool : UNKNOWN_TOOL;
}

function safePath(cwd, value) {
  if (typeof cwd !== 'string' || !cwd || !isAbsolute(cwd) ||
      typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value) ||
      /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  const root = resolve(cwd);
  const rel = relative(root, resolve(root, value));
  if (!rel) return '.';
  if (isAbsolute(rel) || rel.split(/[\\/]/)[0] === '..') return null;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return '.';
  if (parts.some(part => SENSITIVE_PARTS.has(part.toLowerCase()) ||
      SENSITIVE_NAME.test(part) || SENSITIVE_EXT.test(part) ||
      SENSITIVE_WORD.test(part))) return null;
  return parts.join('/');
}

function commandTokens(command) {
  const tokens = [];
  let current = '';
  let quote = null;
  const flush = () => {
    if (current) {
      tokens.push(current);
      current = '';
    }
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ';&|<>`'.includes(ch) ||
        (ch === '$' && command[i + 1] === '(')) {
      flush();
      break;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return tokens;
}

function safeCommand(command) {
  if (typeof command !== 'string') return UNKNOWN_COMMAND;
  const tokens = commandTokens(command);
  if (!tokens.length) return UNKNOWN_COMMAND;
  const base = tokens[0].split(/[\\/]/).filter(Boolean).pop() || '';
  const program = base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '');
  if (!PROGRAMS.has(program)) return UNKNOWN_COMMAND;
  const out = [program];
  const subs = SUBS.get(program);
  let sub = null;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--') break;
    if (token.startsWith('-')) {
      const flag = token.split('=', 1)[0];
      if (SAFE_FLAGS.has(flag.toLowerCase())) {
        out.push(flag);
        continue;
      }
      break;
    }
    const lower = token.toLowerCase();
    if (!sub && subs?.has(lower)) {
      sub = lower;
      out.push(lower);
      if ((program === 'npm' || program === 'pnpm' || program === 'yarn' ||
          program === 'bun') && (lower === 'run' || lower === 'run-script') &&
          tokens[i + 1] && SCRIPTS.has(tokens[i + 1].toLowerCase())) {
        out.push(tokens[++i].toLowerCase());
      }
      continue;
    }
    break;
  }
  return out.join(' ');
}

function safeDetail(input, cwd, tool) {
  if (!input || typeof input !== 'object') return '';
  if (tool === 'apply_patch' && typeof input.input === 'string') {
    const files = new Set();
    for (const line of input.input.split(/\r?\n/)) {
      const match = /^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/.exec(line);
      if (match) files.add(safePath(cwd, match[1]) ?? HIDDEN);
      if (files.size === 6) break;
    }
    return [...files].join(' · ').slice(0, 180);
  }
  if (typeof input.command === 'string' && input.command.trim())
    return safeCommand(input.command);
  const path = typeof input.file_path === 'string' && input.file_path
    ? input.file_path : typeof input.path === 'string' && input.path
      ? input.path : null;
  if (path === null) return '';
  return safePath(cwd, path) ?? HIDDEN;
}

function safeOutput(result) {
  if (typeof result !== 'string' || !result) return null;
  const found = [];
  const exit = result.match(/\bexit[_-]?code\b["']?\s*[:=]\s*(-?\d{1,3})\b/i) ||
    result.match(/\bexit(?:ed)?(?:\s+with)?(?:\s+(?:code|status))?["']?\s*[:=]?\s*(-?\d{1,3})\b/i);
  if (exit) {
    const code = Number(exit[1]);
    if (Number.isInteger(code) && code >= 0 && code <= 255)
      found.push({ index: exit.index, text: `exit ${code}` });
  }
  const kind = word => {
    const value = word.toLowerCase();
    if (value.startsWith('pass')) return 'passed';
    if (value.startsWith('fail')) return 'failed';
    if (value.startsWith('skip')) return 'skipped';
    return 'pending';
  };
  for (const [pattern, numberFirst] of [
    [/\b(\d{1,7})\s+(?:tests?\s+|assertions?\s+)?(passed|passing|pass|failed|failing|fail|skipped|skip|pending)\b/gi, true],
    [/\b(passed|passing|pass|failed|failing|fail|skipped|skip|pending)\b["']?\s*[:=]?\s*(\d{1,7})\b/gi, false]
  ]) {
    for (const match of result.matchAll(pattern)) {
      const value = Number(numberFirst ? match[1] : match[2]);
      found.push({
        index: match.index,
        text: `${value} ${kind(numberFirst ? match[2] : match[1])}`
      });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const parts = [];
  const seen = new Set();
  for (const item of found) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    parts.push(item.text);
  }
  return parts.length ? parts.join(', ') : null;
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0
    ? value : null;
}

function stepTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const total = tokenCount(usage.totalTokens);
  if (total !== null) return total;
  const input = tokenCount(usage.inputTokens);
  const output = tokenCount(usage.outputTokens);
  if (input === null || output === null) return null;
  return tokenCount(input + output + (tokenCount(usage.cacheReadTokens) ?? 0)
    + (tokenCount(usage.cacheWriteTokens) ?? 0));
}

function track(job, state, event) {
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'status' && event.phase === 'step_start') {
    state.start = state.now();
    state.elapsed = null;
    return false;
  }
  // Headless emits committed blocks, not individual tokens. Stop the clock
  // before tools run. This includes request latency and time to first token.
  if (state.start != null && state.elapsed == null &&
      (['thinking','text','tool_call'].includes(event.type) ||
        (event.type === 'status' && event.phase === 'step_end'))) {
    state.elapsed = state.now() - state.start;
  }
  if (event.type === 'tool_call') {
    if (typeof event.callId !== 'string' || !event.callId ||
        event.callId.length > 256 || state.pending.has(event.callId)) return false;
    const entry = {
      at: new Date().toISOString(),
      tool: safeTool(event.tool),
      detail: safeDetail(event.input, job.cwd, event.tool),
      status: 'running'
    };
    job.events.push(entry);
    state.pending.set(event.callId, entry);
    while (job.events.length > MAX_EVENTS) {
      const removed = job.events.shift();
      for (const [id, ref] of state.pending) {
        if (ref === removed) {
          state.pending.delete(id);
          break;
        }
      }
    }
    return true;
  }
  if (event.type === 'tool_result') {
    if (typeof event.callId !== 'string' ||
        (event.status !== 'completed' && event.status !== 'error') ||
        !state.pending.has(event.callId)) return false;
    const entry = state.pending.get(event.callId);
    state.pending.delete(event.callId);
    entry.status = event.status;
    entry.finished = new Date().toISOString();
    const output = /^(pwsh|bash|shell|exec|terminal|command|run_command)$/i.test(entry.tool)
      ? safeOutput(event.result) : null;
    if (output !== null) entry.output = output;
    return true;
  }
  if (event.type === 'status' && event.phase === 'step_end') {
    const step = stepTokens(event.usage);
    const elapsed = state.elapsed;
    state.start = state.elapsed = null;
    const previous = job.usage;
    // A total-only notification doesn't provide a new context sample.
    const sample = tokenCount(event.usage?.inputTokens) !== null &&
      tokenCount(event.usage?.outputTokens) !== null;
    if (step === null) return false;
    if (sample) job.usage = addUsage(previous, event.usage, elapsed);
    const before = job.tokens;
    job.tokens = (before ?? 0) + step;
    return before !== job.tokens || sample;
  }
  return false;
}

export function createTracker(job, now = () => performance.now()) {
  if (!job || typeof job !== 'object') throw new TypeError('job must be an object');
  let state = trackers.get(job);
  if (!state) {
    job.events = [];
    job.tokens = null;
    job.usage = null;
    state = { now, pending: new Map(), feed: null };
    trackers.set(job, state);
  } else {
    if (!Array.isArray(job.events)) job.events = [];
    if (job.tokens === undefined) job.tokens = null;
  }
  if (!state.feed) state.feed = event => track(job, state, event);
  return state.feed;
}
