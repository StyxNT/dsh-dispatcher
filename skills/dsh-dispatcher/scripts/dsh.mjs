import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createApprovals, usesNative } from './approvals.mjs';
import { sanitizeEntry } from './dialogue.mjs';
import {compatible,minimumReviewVersion} from './compat.mjs';
import {modelOptions} from './settings.mjs';
import {monitor} from './budget.mjs';
import { createTracker } from './events.mjs';

export const home = process.env.DISPATCHER_HOME || (process.platform === 'win32'
  ? join(homedir(), 'AppData', 'Local', 'dsh-dispatcher')
  : join(homedir(), '.local', 'state', 'dsh-dispatcher'));

export function runtime() {
  const config = join(home, 'desktop.json');
  const cli = process.env.DSH_CLI;
  const exe = process.env.DSH_DESKTOP_EXE || (!cli && existsSync(config)
    ? JSON.parse(readFileSync(config, 'utf8')).exe : null);
  // Keep discovery, locale and OS essentials. Project credentials and arbitrary
  // host variables are not part of the worker's execution contract.
  const allowed=/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|USERNAME|USER|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|PROCESSOR_ARCHITECTURE|PSMODULEPATH|LANG|LC_ALL|LC_CTYPE|TZ|TERM|SHELL|XDG_(CONFIG|DATA|STATE|CACHE|RUNTIME)_(HOME|DIR))$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.test(key)));
  if (exe) {
    if (!isAbsolute(exe) || !existsSync(exe)) throw Error('Desktop executable missing. Check desktop.json');
    const entry = join(dirname(exe), 'resources', 'app.asar', 'dsh', 'node_modules',
      '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    if (!existsSync(join(dirname(exe), 'resources', 'app.asar'))) throw Error('Desktop package missing');
    env.ELECTRON_RUN_AS_NODE = '1';
    return { bin: exe, args: ['--expose-internals', entry], env, source: 'desktop' };
  }
  if (cli && (!isAbsolute(cli) || !existsSync(cli) || /\.(cmd|bat|ps1)$/i.test(cli)))
    throw Error('DSH_CLI must be an absolute executable or Node entry point');
  if (cli && /\.[cm]?js$/i.test(cli)) return { bin: process.execPath, args: [cli], env, source: 'node' };
  if (!cli && process.platform === 'win32') throw Error('Configure desktop.json or DSH_DESKTOP_EXE first');
  return { bin: cli || 'dsh', args: [], env, source: 'cli' };
}

const headless = ['headless', '--patch', fileURLToPath(new URL('./flash-max.yml', import.meta.url))];

export function defaultApproval(rt) {
  return rt.source==='desktop'?'tiered':'strict';
}

export function doctor(rt) {
  function probe(args) {
    const p = spawnSync(rt.bin, [...rt.args, ...args], {
      env: rt.env, windowsHide: true, timeout: 30000, encoding: 'utf8', shell: false
    });
    if (p.status !== 0) throw Error('DSH probe failed: ' + (p.error?.code || p.status) + ' ' + clean(p.stderr || '').slice(-400));
    return p.stdout;
  }
  const version = probe(['--version']).trim();
  const help = probe([...headless, '--help']);
  for (const flag of ['--json', '--session-id', '--permission-mode', '--approval-policy']) {
    if (!help.includes(flag)) throw Error('Headless missing ' + flag);
  }
  return { source: rt.source, version, headless: true,
    defaultApproval: defaultApproval(rt),
    minimumReviewVersion,
    reviewCompatible:rt.source==='desktop'&&compatible(version) };
}

export function clean(text) {
  return text.replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{10,}/gi, '[REDACTED]')
    .replace(/((?:authorization|api[_-]?key|token|password|secret)["']?\s*[:=]\s*["']?(?:Bearer\s+)?)[^"'\s,}]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[\w.-]+/gi, '$1[REDACTED]');
}

// Keep the worker's local transcript separate from status and tool metadata.
export async function execute(rt, job, prompt, publish, cancelled, activity) {
  const track = createTracker(job);
  job.warnings=[];
  const checkBudget=monitor(job);
  const native=usesNative(job);
  const review=job.approval!=='strict';
  if((job.approvalVersion!==undefined && job.approvalVersion!==2 && !(job.approvalVersion===3&&job.approval==='tiered')) ||
     (job.approval==='graded' && job.approvalVersion!==2) ||
     !['sandbox','tiered','graded','supervised','strict'].includes(job.approval) ||
     job.permission!==(job.base?'workspace-write':'read-only'))throw Error('Invalid dispatcher permissions');
  const dir = join(home,'tasks',job.id);
  const flags = [...headless];
  const {model,reasoningEffort}=modelOptions(job);
  const custom=model!=='deepseek-flash'||reasoningEffort!=='max';
  if (review||custom) {
    let yaml=readFileSync(flags[2],'utf8');
    if(custom){
      yaml=yaml.replace(/^(    model: ).+$/m,(_,prefix)=>prefix+JSON.stringify(model))
        .replace(/^(    reasoningEffort: ).+$/m,(_,prefix)=>prefix+JSON.stringify(reasoningEffort));
      if(!yaml.includes('model: '+JSON.stringify(model))||!yaml.includes('reasoningEffort: '+JSON.stringify(reasoningEffort)))
        throw Error('Invalid dispatcher model template');
    }
    if(review){
      if (!['desktop','node'].includes(rt.source)) throw Error('Review requires a compatible desktop runtime');
      const plugin = new URL(native?'./native-plugin.mjs':'./review-plugin.mjs',import.meta.url).href;
      yaml+='\n- insert:\n    - id: dispatcher-review\n      name: '+JSON.stringify(plugin)+'\n';
    }
    flags[2]=join(dir,(review?'review-':'model-')+job.attempt+'.yml');
    writeFileSync(flags[2],yaml,{flag:'wx',mode:0o600});
  }
  const args = [...rt.args, ...flags, '--json', '--permission-mode', job.permission,
    '--approval-policy', native?'ask':'never'];
  if (job.session) args.push('--session-id', job.session);
  args.push('-');
  const proc = spawn(rt.bin, args, {
    env: {...rt.env,DISPATCH_DETAILS:activity?'1':'0',DISPATCH_BRIDGE:native?job.approval:'',DISPATCH_REVIEW_ALL:job.approval==='supervised'?'1':'0'},
    cwd: job.cwd, windowsHide: true, shell: false,
    stdio: review ? ['pipe','pipe','pipe','ipc'] : ['pipe','pipe','pipe']
  });
  let stop, fault, final, opened = false, diagnostic = '';
  const closed = new Promise(resolve => {
    proc.on('error', e => { fault = e.code || 'spawn failed'; });
    proc.once('close', code => resolve(code));
  });
  proc.stdin.on('error', e => { fault = e.code; });
  proc.stderr.on('data', b => {
    for (const line of String(b).split(/\r?\n/)) {
      if (/^(?:Error:|dsh: (?!reasoning)|[A-Z_]+:)/i.test(line)) diagnostic = clean(line).slice(0, 360);
    }
  });
  const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  let force;
  function abort(reason) {
    if (stop) return;
    stop = reason;
    proc.kill('SIGTERM');
    force = setTimeout(() => proc.kill('SIGKILL'), 3000);
  }
  const interrupt = () => abort('cancelled');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let ready = !review, startup;
  function failReview() {
    fault = 'Approval channel failed. Check desktop compatibility and plugin.';
    abort('failed');
  }
  const broker = review && createApprovals({
    dir,job,publish,details:!!activity,cancelled:()=>!!stop || cancelled(),
    send:m=>proc.send(m,err=>{if(err && !stop) failReview();})
  });
  if (review) {
    startup = setTimeout(failReview,30000);
    proc.on('message', m => {
      if (stop) return;
      try {
        if (!ready) {
          if (m?.type !== 'ready'||(native && (m.bridge!=='native' || m.mode!==job.approval))) return failReview();
          ready = true;
          clearTimeout(startup);
          proc.stdin.end(prompt,'utf8');
        } else broker.message(m);
      } catch { failReview(); }
    });
  }
  const timer = setInterval(() => {
    if (cancelled()) return interrupt();
    if(!stop && checkBudget()){
      try { publish(); }
      catch { fault='Unable to persist task progress'; return abort('failed'); }
    }
    if (review && !stop) {
      try { broker.poll(); } catch { failReview(); }
    }
  }, 250);
  const deadline = setTimeout(() => abort('timeout'), job.timeout * 1000);
  try {
    if (!review) proc.stdin.end(prompt, 'utf8');
    for await (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { fault = 'invalid JSON stream'; continue; }
      if (!event?.type || final) { fault = 'unexpected event'; continue; }
      if (event.type === 'session') {
        if (opened || !/^[a-z0-9._-]{1,200}$/i.test(event.sessionId || '') ||
            (job.session && job.session !== event.sessionId)) {
          fault = 'session mismatch'; abort('failed'); continue;
        }
        job.session = event.sessionId;
        opened = true;
        publish();
      }
      if (opened && !fault) activity?.(event,job.tools);
      if (event.type === 'tool_call') job.tools++;
      const changed=track(event);
      if (checkBudget(event) || changed || event.type === 'tool_call') publish();
      if (event.type === 'error') fault = clean(String(event.message || event.error?.message || 'DSH error')).slice(0,360);
      if (event.type === 'final') final = event;
    }
    job.exitCode = await closed;
    if (!ready) fault = 'Review plugin not ready. No assignment sent.';
    if (review && broker.incomplete())
      fault = 'Incomplete or failed DSH tool review';
    job.reason = final?.reason?.kind ?? null;
    if (stop || fault || job.exitCode !== 0 || !opened || final?.sessionId !== job.session ||
        job.reason !== 'completed' || typeof final?.text !== 'string' || !final.text.trim()) {
      job.status = stop || 'failed';
      job.errorCode=stop==='timeout'?'TIMEOUT':stop==='cancelled'?'CANCELLED':
        fault?'PROTOCOL_ERROR':job.exitCode!==0?'PROCESS_EXIT':'INVALID_REPORT';
      job.error = fault || diagnostic || stop || (job.exitCode!==0?'Worker exit code '+job.exitCode:
        job.reason && job.reason!=='completed'?job.reason:'missing valid final event');
      return;
    }
    job.status = 'reported';
    const reply=sanitizeEntry(final.text);
    job.answer = reply.text;
    job.truncated = reply.truncated;
  } finally {
    if (proc.exitCode === null && !proc.signalCode && proc.pid) proc.kill('SIGKILL');
    await closed;
    clearTimeout(startup);
    clearInterval(timer); clearTimeout(deadline); clearTimeout(force);
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    if (review) broker.end(stop==='timeout'?'expired':'cancelled');
  }
}
