import {sanitizeEntry} from './dialogue.mjs';

// This transcript is for the local viewer only. Never put it in job state,
// the CLI response, or another model's prompt.
const LIMIT = 160, MAX_CHARS = 96000, BLOCK = 8000;
function entry(type, text, after, at, truncated=false) {
  if (!['thinking','text'].includes(type) || typeof text !== 'string' ||
      !Number.isSafeInteger(after) || after < 0 || !Number.isFinite(Date.parse(at))) return;
  const safe = sanitizeEntry(text.trim());
  if (!safe.text) return;
  return {type, at, after, text:safe.text.slice(0,BLOCK),
    truncated:!!truncated || safe.truncated || safe.text.length > BLOCK};
}

export function publicActivity(data) {
  if (!Array.isArray(data?.blocks)) return;
  const blocks = data.blocks.slice(-LIMIT).map(b=>b && entry(b.type,b.text,b.after,b.at,b.truncated)).filter(Boolean);
  return {blocks, clipped:!!data.clipped};
}

export function collectActivity(write) {
  const data = {blocks:[],clipped:false};
  let chars = 0, pending = [];
  function add(block) {
    data.blocks.push(block);
    chars += block.text.length;
    while (chars > MAX_CHARS || data.blocks.length > LIMIT) {
      chars -= data.blocks.shift().text.length;
      data.clipped = true;
    }
  }
  return (event, tools) => {
    // Headless emits the last answer as both text and final. Only publish
    // intermediate text once a subsequent tool invocation confirms it.
    if (event.type === 'tool_call' && pending.length) {
      pending.forEach(add);
      pending = [];
    } else if (event.type === 'thinking' || event.type === 'text') {
      const block = entry(event.type,event.text,tools,new Date().toISOString());
      if (!block) return;
      if (event.type === 'text') {
        pending.push(block);
        if (pending.length > LIMIT) {pending.shift();data.clipped = true;}
        return;
      }
      add(block);
    } else return;
    write(data);
  };
}
