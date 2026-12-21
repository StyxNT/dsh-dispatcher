import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApprovals} from '../skills/dsh-dispatcher/scripts/approvals.mjs';
import {operationOf,reviewDetail,attachDetails} from '../skills/dsh-dispatcher/scripts/approval-detail.mjs';
import {approvalHistory} from '../skills/dsh-dispatcher/web/approvals.mjs';

test('denied operations stay scoped to their call in local dialogue history',t=>{
  const dir=mkdtempSync(join(tmpdir(),'review-preview-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const details of [true,false]){
    const job={attempt:details?1:2,approval:'graded',approvalVersion:2,permission:'read-only',approvals:[]};
    const q=createApprovals({dir,job,details,cancelled:()=>false,publish(){},send(){}});
    const calls=[
      {id:randomUUID(),tool:'pwsh',action:JSON.stringify({command:'Remove-Item demo.txt'}),risk:'high',decision:'deny',reason:'Deletes an unrelated file'},
      {id:randomUUID(),tool:'read',action:JSON.stringify({file_path:'example.txt'}),risk:'low',decision:'allow'}
    ];
    for(const {id,action,tool} of calls)q.message({type:'start',id,action,tool});
    for(const c of [...calls].reverse())q.message({type:'verdict',...c,hard:c.risk==='high'});
    const raw=readFileSync(join(dir,'approval-history-'+job.attempt+'.jsonl'),'utf8');
    const events=raw.trim().split('\n').map(s=>JSON.parse(s));
    const rows=approvalHistory(events);
    assert.doesNotMatch(JSON.stringify([job,rows]),/demo.txt|example.txt|unrelated/);
    attachDetails(rows,events);
    if(details){
      assert.equal(rows[0].operation,'命令 · Remove-Item demo.txt');
      assert.equal(rows[0].reason,calls[0].reason);
      assert.equal(rows[0].decision,'deny');
      assert.equal(rows[0].outcome,'rejected');
      assert.equal(rows[1].operation,'目标 · example.txt');
      assert.equal(rows[1].decision,'allow');
      assert.equal(rows[1].reason,undefined);
    }else assert.doesNotMatch(raw,/demo.txt|example.txt|unrelated/);
  }
});

test('previews exclude file bodies, unexpected properties, unsafe commands and unsupported reasons',()=>{
  const op=(tool,args)=>operationOf(tool,JSON.stringify(args));
  assert.equal(op('write',{file_path:'f.txt',content:'private'}),'目标 · f.txt  ·  写入 7 字符');
  assert.equal(op('apply_patch',{input:'*** Update File: f.txt\n+private'}),'Update File · f.txt');
  assert.equal(op('pwsh',{command:'fake --password example'}),undefined);
  assert.equal(reviewDetail(null,{risk:'low',decision:'allow',reason:'fake'}).reason,undefined);
  assert.equal(reviewDetail(null,{risk:'high',decision:'deny',reason:'password=example'}).reason,undefined);
  assert.deepEqual(reviewDetail(undefined,{risk:'high',decision:'deny'}),{decision:'deny'});
  assert.ok(reviewDetail('x '.repeat(600)).operation.endsWith('…'));
});

test('preview budgets include the ellipsis',()=>{
  const value='长文'.repeat(400);
  const detail=reviewDetail(value,{risk:'high',decision:'deny',reason:value});
  assert.equal(detail.operation.length,640);
  assert.equal(detail.reason.length,600);
});
