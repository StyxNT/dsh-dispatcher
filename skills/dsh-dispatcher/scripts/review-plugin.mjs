// Loaded only by a compatible desktop Headless process. No task gets the Auto
// permission preset. Use the shipped reviewer as a separate, advisory gate.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {compatible} from './compat.mjs';
export const name = 'dispatcher-review';
export const inject = ['llm','permissionPresets','tools','workingDirectory','approval','sessions'];

export async function reviewer(ctx) {
  const base = join(process.resourcesPath,'app.asar','dsh','node_modules','@deepseek-ai');
  const pkg = 'dsh-experimental-auto-review';
  const meta = JSON.parse(readFileSync(join(base,pkg,'package.json'),'utf8'));
  if (!compatible(meta.version)) throw Error('Unsupported DSH review integration');
  const load = mod => import(pathToFileURL(join(base,mod,'lib','index.js')).href);
  const auto = await load(pkg);
  const { BlockAssembler } = await load('dsh-llm');
  const { Context } = await load('cordis');
  const active = new AsyncLocalStorage();
  let review;
  // The bundle exposes apply(), not a standalone classifier. Give it a private
  // preset registry with no sessions to mutate, and capture only its gate.
  // Actual sandbox, approvals, downstream gates and tool guards remain in force.
  auto.apply({
    [Context.root]: ctx[Context.root],
    sessions: { list: () => [] },
    permissionPresets: { current: () => 'auto', registerAuto: () => () => {} },
    approval: { overrideOf: () => 'ask' },
    workingDirectory: ctx.workingDirectory,
    effect: ctx.effect.bind(ctx),
    on(event, handler) {
      if (event !== 'tools/pre-execute' || review) throw Error('Unexpected DSH review hook');
      review = handler;
      return () => { review = undefined; };
    },
    llm: {
      async *stream(options) {
        const state = active.getStore();
        if (!state || options.purpose !== 'auto-review') throw Error('Missing review context');
        const assembler = new BlockAssembler();
        for await (const chunk of ctx.llm.stream(options)) {
          if (chunk.type === 'usage') {
            const u = chunk.usage;
            const counts = [u.inputTokens,u.outputTokens,u.cacheReadTokens??0,u.cacheWriteTokens??0];
            if (counts.every(n=>Number.isSafeInteger(n) && n>=0))
              state.tokens = counts.reduce((sum,n)=>sum+n,0);
          }
          assembler.push(chunk);
          yield chunk;
        }
        // Capture the optional public denial reason. The bundle validates the complete
        // answer, including duplicate keys and permitted decision pairs.
        const {risk,decision,reason} = JSON.parse(assembler.blocks().at(-1).text);
        state.risk = risk;
        state.decision = decision;
        if(decision==='deny' && typeof reason==='string' && reason.length<=8192) state.reason=reason;
      }
    }
  });
  if (!review) throw Error('Missing DSH review hook');
  return async (exec,state) => {
    const verdict = await active.run(state, () => review(exec, async () => ({kind:'allow'})));
    if (verdict.kind === 'allow' && state.decision === 'allow' && ['low','medium'].includes(state.risk)) return state.risk;
    if (verdict.kind === 'ask' && state.decision === 'deny' && ['medium','high'].includes(state.risk))
      return state.risk;
    return 'error';
  };
}

// Only legacy model-reviewed jobs resume with native escalation disabled.
export async function apply(ctx) {
  if (!process.send || !process.connected) throw Error('Dispatcher IPC required');
  const classify = await reviewer(ctx);
  const expected = process.argv[process.argv.indexOf('--permission-mode')+1];
  if (!['workspace-write','read-only'].includes(expected)) throw Error('Restricted sandbox required');
  const confined = exec => exec.agent && !exec.signal.aborted &&
    ctx.permissionPresets.permissionState(exec.agent.session).sandbox === expected &&
    ctx.approval.overrideOf(exec.agent.session) === 'never';
  const cleared = new WeakMap();
  const waiting = new Map();
  process.on('message', message => {
    if (message?.type === 'decision') waiting.get(message.id)?.(message.allow === true);
  });
  process.once('disconnect', () => {
    for (const finish of waiting.values()) finish(false);
    process.exit(1);
  });
  process.channel.unref();
  const deny = {kind:'deny',reason:'Dispatcher review did not authorize this action. Stop and report the blocker.'};
  ctx.tools.guard(exec => {
    const snapshot=cleared.get(exec);
    if (!cleared.delete(exec) || !confined(exec) || snapshot!==JSON.stringify(exec.arguments)) return deny.reason;
  });
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!confined(exec)) return deny;
    const snapshot=JSON.stringify(exec.arguments);
    // DSH checks PTC inner calls separately. Only the outer transport is exempt.
    if (exec.parent === undefined && exec.name === 'run_code') {
      if (exec.arguments?.sandbox_permissions != null) return deny;
      cleared.set(exec,snapshot);
      return next();
    }
    const id = randomUUID();
    process.send({type:'start',id,tool:exec.name});
    let risk = 'error';
    const state = {};
    try { risk = await classify(exec,state); } catch { /* fail closed */ }
    const forced = process.env.DISPATCH_REVIEW_ALL === '1';
    const hard = snapshot!==JSON.stringify(exec.arguments) || risk === 'high' || risk === 'error' || exec.arguments?.sandbox_permissions != null;

    const allowed = await new Promise(resolve => {
      const cancel = () => {
        process.send({type:'withdraw',id});
        finish(false);
      };
      function finish(ok) {
        waiting.delete(id);
        exec.signal.removeEventListener('abort',cancel);
        resolve(ok);
      }
      waiting.set(id,finish);
      if (exec.signal.aborted) return cancel();
      exec.signal.addEventListener('abort',cancel,{once:true});
      const ask = !hard && (forced || state.decision === 'deny');
      const action = ask || process.env.DISPATCH_DETAILS==='1' ? snapshot : undefined;
      process.send({type:'verdict',id,risk,hard,decision:state.decision,reason:state.reason,tokens:state.tokens,action: action?.length <= 4096 ? action : undefined});
    });
    if (!allowed || hard || !confined(exec) || snapshot!==JSON.stringify(exec.arguments)) return deny;
    cleared.set(exec,snapshot);
    return next();
  }, {prepend:true});
  process.send({type:'ready'});
}
