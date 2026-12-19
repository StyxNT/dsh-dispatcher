// Pure view-state helpers for the browser dashboard. No DOM and no dependencies.

const UNKNOWN_WORKSPACE = 'unknown';
const collator = new Intl.Collator('zh-CN', {numeric: true});

export function phase(j) {
  return j.status === 'reported'
    ? (j.review === 'accept' ? 'accepted' : j.review === 'revise' ? 'revise' : 'pending')
    : j.status;
}

export function group(j) {
  return ['accepted', 'pending', 'running'].includes(phase(j)) ? phase(j) : 'issues';
}

function workspaceIdOf(j) {
  const id = j?.workspaceId;
  return typeof id === 'string' && id ? id : UNKNOWN_WORKSPACE;
}

function projectOf(j) {
  const project = j?.project;
  return typeof project === 'string' && project.trim() ? project : '未命名';
}

function shortIds(entries) {
  const ids = entries.map(entry => entry.id);
  const longest = Math.max(2, ...ids.map(id => id.length));
  let length = Math.min(6, longest);
  let shorts = ids.map(id => id === UNKNOWN_WORKSPACE ? id : id.slice(0, length));
  while (new Set(shorts).size !== shorts.length && length < longest) {
    length = Math.min(longest, length + 2);
    shorts = ids.map(id => id === UNKNOWN_WORKSPACE ? id : id.slice(0, length));
  }
  return shorts;
}

function buildWorkspaces(all) {
  const byId = new Map();
  for (const j of all) {
    const id = workspaceIdOf(j);
    const existing = byId.get(id);
    if (existing) existing.count++;
    else byId.set(id, {id, name: projectOf(j), count: 1});
  }
  const byName = new Map();
  for (const entry of byId.values()) {
    const bucket = byName.get(entry.name);
    if (bucket) bucket.push(entry);
    else byName.set(entry.name, [entry]);
  }
  const workspaces = [];
  for (const [name, entries] of byName) {
    const suffix = entries.length > 1 ? shortIds(entries) : [];
    entries.forEach((entry, index) => {
      workspaces.push({
        id: entry.id,
        label: entries.length > 1 ? `${name} (${suffix[index]})` : name,
        count: entry.count,
      });
    });
  }
  return workspaces.sort((a, b) => collator.compare(a.label, b.label) || collator.compare(a.id, b.id));
}

function matchesQuery(j, query) {
  return [j?.id, j?.title, j?.project]
    .some(value => String(value ?? '').toLowerCase().includes(query));
}

export function viewOf(all, {workspace = '', query = '', filter = 'all', selected = ''} = {}) {
  const list = Array.isArray(all) ? all : [];
  const workspaces = buildWorkspaces(list);
  const known = new Set(workspaces.map(item => item.id));
  const activeWorkspace = typeof workspace === 'string' && known.has(workspace) ? workspace : '';
  const q = String(query ?? '').trim().toLowerCase();
  const scoped = list.filter(j =>
    (!activeWorkspace || workspaceIdOf(j) === activeWorkspace) &&
    (!q || matchesQuery(j, q)));
  const counts = {all: scoped.length, running: 0, pending: 0, accepted: 0, issues: 0};
  for (const j of scoped) counts[group(j)]++;
  const rows = scoped.filter(j => filter === 'all' || group(j) === filter);
  const matched = rows.find(j => j?.id === selected);
  return {
    workspaces,
    workspace: activeWorkspace,
    counts,
    rows,
    selected: matched ? matched.id : (rows[0]?.id ?? ''),
  };
}
