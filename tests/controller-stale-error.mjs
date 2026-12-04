import http from 'node:http';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';

const state={native:true,controlProtocol:10,engineProtocol:1,token:'test',quality:'balanced',format:{channels:2},owner:null,inviteSource:null,live:false,account:{phase:'signed-in'},accountConnection:{plan:'free',planKnown:false},accountError:'Previous start failed',publicSiteReady:true,listenerURL:'https://example.invalid/listen#test'};
const actions=[];
const server=http.createServer(async(req,res)=>{
  const reply=value=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(req.url==='/api/studio')return reply(state);
  let bytes='';for await(const chunk of req)bytes+=chunk;
  const body=JSON.parse(bytes);
  if(req.url==='/api/control'){
    actions.push(body.action);
    if(body.action==='generate')Object.assign(state,{owner:101,inviteSource:101,inviteRequest:body.requestId,accountError:''});
    if(body.action==='start')state.live=true;
  }
  reply({ok:true});
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const unblock=setTimeout(()=>{state.accountConnection.planKnown=true;},1000);
const child=spawn('./build/controller-protected-recovery',[`http://127.0.0.1:${server.address().port}`,'--stale-error'],{stdio:'inherit'});
const timeout=setTimeout(()=>child.kill(),15000);
try{
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(code,0);assert(actions.includes('generate'));assert(actions.includes('start'));
}finally{clearTimeout(unblock);clearTimeout(timeout);await new Promise(resolve=>server.close(resolve));}
