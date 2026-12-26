import {fork} from 'node:child_process';

const entry = new URL('./dispatch.mjs', import.meta.url);

// A short-lived IPC channel carries one assignment and one startup receipt.
// DSH has its own separate IPC channel inside execute().
export function launch(op,id,text) {
  return new Promise((resolve,reject)=>{
    const child=fork(entry,[op,id,'--worker'],{
      detached:true, windowsHide:true, execArgv:[],
      stdio:['ignore','ignore','ignore','ipc']
    });
    const timer=setTimeout(()=>finish(Error('Startup unconfirmed. Check status before retrying.')),30000);
    let settled=false;
    function finish(error,receipt) {
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(child.connected)child.disconnect();
      child.unref();
      if(error)reject(error);
      else resolve(receipt);
    }
    child.on('error',err=>finish(err));
    child.once('exit',()=>finish(Error('Worker exited before startup. Check status.')));
    child.once('disconnect',()=>finish(Error('Startup channel closed. Check status.')));
    child.once('message',message=>{
      if(message?.error)return finish(Object.assign(Error(message.error),{errorCode:message.errorCode,nextAction:message.nextAction}));
      if(message?.id!==id || message.pid!==child.pid || message.status!=='running')
        return finish(Error('Invalid startup receipt'));
      finish(null,message);
    });
    child.send({text},err=>{if(err)finish(err);});
  });
}

export function assignment() {
  return new Promise((resolve,reject)=>{
    const lost=()=>reject(Error('No assignment received'));
    process.once('disconnect',lost);
    process.once('message',message=>{
      process.off('disconnect',lost);
      if(typeof message?.text!=='string' || !message.text.trim() || message.text.length>64000)
        return reject(Error('Invalid assignment'));
      resolve(message.text);
    });
  });
}
