// Pure view-state helpers for the browser dashboard. No DOM and no dependencies.

const UNKNOWN_WORKSPACE = 'unknown';
const UNGROUPED = 'ungrouped';
const UNGROUPED_LABEL = '未分组';
const collator = new Intl.Collator('zh-CN', {numeric: true});

export function phase(j) {
  if (j.status === 'failed' && j.review === 'accept') return 'rechecked';
  return j.status === 'reported'
    ? (j.review === 'accept' ? 'accepted' : j.review === 'revise' ? 'revise' : 'pending')
    : j.status;
}

export function group(j) {
  const state = phase(j);
  if (state === 'rechecked') return 'accepted';
  return ['accepted', 'pending', 'running'].includes(state) ? state : 'issues';
}

function workspaceIdOf(j) {
  const id = j?.workspaceId;
  return typeof id === 'string' && id ? id : UNKNOWN_WORKSPACE;
}

function projectOf(j) {
  const project = j?.project;
  return typeof project === 'string' && project.trim() ? project : '未命名';
}

export function parentOf(j) {
  const id = j?.parentId;
  return typeof id === 'string' && id.trim() ? id : UNGROUPED;
}

function parentTitleOf(j) {
  const title = j?.parentTitle;
  return typeof title === 'string' && title.trim() ? title : '';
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

function buildParents(all, workspace) {
  const byId = new Map();
  for (const j of all) {
    if (workspace && workspaceIdOf(j) !== workspace) continue;
    const id = parentOf(j);
    const title = parentTitleOf(j);
    const existing = byId.get(id);
    if (existing) {
      existing.count++;
      existing.workspaces.add(workspaceIdOf(j));
      if (!existing.title && title) existing.title = title;
    } else {
      byId.set(id, {id, title, project: projectOf(j), workspaces:new Set([workspaceIdOf(j)]), count: 1});
    }
  }
  const entries = [];
  let ungrouped = null;
  for (const entry of byId.values()) {
    if (entry.id === UNGROUPED) {
      ungrouped = entry;
      continue;
    }
    const title = entry.title || '未命名';
    const context=entry.workspaces.size>1 ? entry.workspaces.size+' 个工作区' : entry.project;
    entries.push({
      id: entry.id,
      base: workspace ? title : `${title} · ${context}`,
      count: entry.count,
    });
  }
  const byLabel = new Map();
  for (const entry of entries) {
    const bucket = byLabel.get(entry.base);
    if (bucket) bucket.push(entry);
    else byLabel.set(entry.base, [entry]);
  }
  const labels = new Map();
  for (const [base, bucket] of byLabel) {
    if (bucket.length === 1 && !(ungrouped && base === UNGROUPED_LABEL)) {
      labels.set(bucket[0], base);
      continue;
    }
    const suffix = shortIds(bucket);
    bucket.forEach((entry, index) => labels.set(entry, `${base} (${suffix[index]})`));
  }
  const parents = entries.map(entry => ({
    id: entry.id,
    label: labels.get(entry),
    count: entry.count,
  }));
  if (ungrouped) parents.push({id: UNGROUPED, label: UNGROUPED_LABEL, count: ungrouped.count});
  return parents;
}

function matchesQuery(j, query) {
  return [j?.id, j?.title, j?.project, j?.parentTitle]
    .some(value => String(value ?? '').toLowerCase().includes(query));
}

export function viewOf(all, {workspace = '', parent = '', query = '', filter = 'all', selected = ''} = {}) {
  const list = Array.isArray(all) ? all : [];
  const workspaces = buildWorkspaces(list);
  const known = new Set(workspaces.map(item => item.id));
  const activeWorkspace = typeof workspace === 'string' && known.has(workspace) ? workspace : '';
  const parents = buildParents(list, activeWorkspace);
  const knownParents = new Set(parents.map(item => item.id));
  const activeParent = typeof parent === 'string' && knownParents.has(parent) ? parent : '';
  const q = String(query ?? '').trim().toLowerCase();
  const scoped = list.filter(j =>
    (!activeWorkspace || workspaceIdOf(j) === activeWorkspace) &&
    (!activeParent || parentOf(j) === activeParent) &&
    (!q || matchesQuery(j, q)));
  const counts = {all: scoped.length, running: 0, pending: 0, accepted: 0, issues: 0};
  for (const j of scoped) counts[group(j)]++;
  const rows = scoped.filter(j => filter === 'all' || group(j) === filter);
  const matched = rows.find(j => j?.id === selected);
  return {
    workspaces,
    workspace: activeWorkspace,
    parents,
    parent: activeParent,
    counts,
    rows,
    selected: matched ? matched.id : (rows[0]?.id ?? ''),
  };
}
