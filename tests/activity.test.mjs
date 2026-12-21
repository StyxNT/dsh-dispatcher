import test from 'node:test';
import assert from 'node:assert/strict';
import {collectActivity} from '../skills/dsh-dispatcher/scripts/activity.mjs';

test('order blocks around tool calls and omit duplicated final text and raw output',()=>{
  let result;
  const feed=collectActivity(data=>result=structuredClone(data));
  feed({type:'text',text:'starting'},0);
  feed({type:'tool_call',input:'private'},0);
  feed({type:'tool_result',result:'private'},1);
  feed({type:'thinking',text:'fixture'},1);
  feed({type:'text',text:'done'},1);
  feed({type:'final',text:'done'},1);
  assert.deepEqual(result.blocks.map(b=>[b.type,b.after,b.text]),[['text',0,'starting'],['thinking',1,'fixture']]);
  assert.equal(result.clipped,false);
});

test('bound retained events, per-block length and aggregate size',()=>{
  let result;
  const feed=collectActivity(data=>result=data);
  for(let n=0;n<170;n++)feed({type:'thinking',text:'demo'},n);
  assert.equal(result.blocks.length,160);
  assert.equal(result.clipped,true);
  for(let n=0;n<16;n++)feed({type:'thinking',text:'X'.repeat(8100)},n);
  assert(result.blocks.every(b=>b.text.length===8000&&b.truncated));
  assert(result.blocks.reduce((n,b)=>n+b.text.length,0)<=96000);
});
