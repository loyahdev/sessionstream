import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DashboardClient} from '../server/dashboard-client.mjs';
function fixture(){
 let time=Date.parse('2026-11-03T23:59:50Z'),failure=null,renewals=0;
 const secrets=new Map(),requests=[],denied=[];
 const account={identity:{sub:'user_a'},issuer:'https://clerk.example',clientId:'public',status(){return {phase:this.identity?'signed-in':'signed-out'};},accessCredential:()=> 'oauth-access',renew:async()=>{renewals++;}};
 const storeFactory=sub=>({read:async()=>secrets.get(sub)||null,write:async v=>secrets.set(sub,v),clear:async()=>secrets.delete(sub)});
 const client=new DashboardClient({account,storeFactory,autoTimer:false,now:()=>time,onDenied:m=>denied.push(m),fetchImpl:async(url,options)=>{
   requests.push({url,body:options.body,authorization:options.headers.Authorization});
   if(failure){const f=failure;failure=null;if(f==='network')throw Error('offline');return Response.json({error:'denied'}, {status:f});}
   return Response.json(url.endsWith('/enroll')?{deviceCredential:'a'.repeat(64)}:{plan:'pro',listeners:8,duplicate:false});
 }});
 return {client,account,secrets,requests,denied,advance:ms=>time+=ms,fail:v=>failure=v,renewals:()=>renewals};
}
test('versioned enrollment and zero report, cumulative counters across UTC midnight, pause/resume',async()=>{
 const f=fixture(),c=f.client;assert((await c.authorizeStart()).ok);
 assert(f.requests[0].url.endsWith('/v1/enroll'));assert.equal(f.requests[1].authorization,'Bearer oauth-access');
 assert.deepEqual(JSON.parse(f.requests[1].body).totals[0],{date:'2026-11-03',seconds:0,listenerSeconds:0,bytes:0});
 c.audio(1,2,80000);f.advance(11000);c.audio(1,2,80000);await c.stopped();
 const report=JSON.parse(f.requests.at(-1).body);assert.equal(report.live,false);assert.equal(report.totals.length,2);
 assert.equal(report.totals.reduce((n,t)=>n+t.seconds,0),2);assert.equal(report.totals.reduce((n,t)=>n+t.listenerSeconds,0),4);
 c.audio(1,2,80000);assert((await c.authorizeStart()).ok);c.audio(1,1,40000);await c.stopped();
 assert.equal(JSON.parse(f.requests.at(-1).body).totals.reduce((n,t)=>n+t.seconds,0),3);
 assert.equal(c.listenerLimit,8);assert.equal(c.plan,'pro');assert.equal(c.status().planKnown,true);assert(!JSON.stringify(c.status()).includes('aaaa'));
});
test('network and 503 retries preserve exact bytes and sequence while counters continue',async()=>{
 const f=fixture(),c=f.client;await c.authorizeStart();f.advance(15000);c.audio(1,1,40000);f.fail('network');await c.tick();const pending=f.requests.at(-1).body;
 c.audio(1,1,40000);f.advance(1000);f.fail(503);await c.tick();assert.equal(f.requests.at(-1).body,pending);
 f.advance(2000);await c.tick();assert.equal(f.requests.at(-1).body,pending);f.advance(15000);await c.tick();
 const next=JSON.parse(f.requests.at(-1).body);assert.equal(next.sequence,JSON.parse(pending).sequence+1);assert.equal(next.totals.reduce((n,t)=>n+t.seconds,0),2);
});
test('401 uses existing token renewal and retries identical report',async()=>{
 const f=fixture();await f.client.authorizeStart();f.advance(15000);f.fail(401);await f.client.tick();assert.equal(f.renewals(),1);assert.equal(f.requests.at(-1).body,f.requests.at(-2).body);
});
test('revocation blocks reporting and streaming until explicit reconnect with a new ID',async()=>{
 const f=fixture(),c=f.client;await c.authorizeStart();const old=JSON.parse(f.secrets.get('user_a')).device;
 f.advance(15000);f.fail(403);await c.tick();assert(c.status().reconnectRequired);const n=f.requests.length;
 f.advance(15000);await c.tick();assert.equal(f.requests.length,n);assert(!(await c.authorizeStart()).ok);
 await c.reconnectAfterSignIn({sub:f.account.identity.sub,status:403});assert.notEqual(JSON.parse(f.secrets.get('user_a')).device,old);assert(!c.status().reconnectRequired);assert(f.denied.length);
});
test('device/session limits never fall back to anonymous or silently enroll another device',async()=>{
 for(const stage of ['enroll','start']){const f=fixture();if(stage==='start')await f.client.tick();f.fail(409);assert(!(await f.client.authorizeStart()).ok);assert(f.client.blocked);const n=f.requests.length;await f.client.authorizeStart();assert.equal(f.requests.length,n);}
});
test('account scoping, process runs and required Free sign-in',async()=>{
 const f=fixture();await f.client.authorizeStart();await f.client.stopped();const run=f.client.run;
 f.account.identity={sub:'user_b'};await f.client.tick();assert(f.secrets.has('user_a'));assert(f.secrets.has('user_b'));assert.notEqual(f.client.run,run);
 f.account.identity=null;await f.client.tick();const count=f.requests.length;assert.equal((await f.client.authorizeStart()).status,401);assert.equal(f.requests.length,count);assert.equal(f.client.listenerLimit,3);
});
test('pending live retry is followed by a new stop report; lease timeout stops audio',async()=>{
 const f=fixture(),c=f.client;await c.authorizeStart();f.advance(15000);f.fail('network');await c.tick();const failed=f.requests.at(-1).body;
 await c.stopped();assert.equal(f.requests.at(-2).body,failed);assert.equal(JSON.parse(f.requests.at(-1).body).live,false);
 await c.authorizeStart();f.advance(30000);f.fail('network');await c.tick();assert(!c.live);assert(f.denied.length);
});
test('lost enrollment response retries original ID after process restart',async()=>{
 const f=fixture();f.fail('network');await f.client.tick();const id=JSON.parse(f.requests.at(-1).body).device;
 f.advance(1000);f.fail(409);await f.client.tick();assert.equal(JSON.parse(f.requests.at(-1).body).device,id);assert(f.client.blocked);
});

test('Cloud calls reuse Pro authentication and the installation credential, never caller-provided device identity',async()=>{const f=fixture();try{await f.client.cloud('status',{device:'forged',deviceCredential:'forged',run:'forged'});const request=f.requests.find(r=>r.url.endsWith('/cloud'));assert(request);const body=JSON.parse(request.body);assert.notEqual(body.device,'forged');assert.match(body.deviceCredential,/^[a-f0-9]{64}$/);assert.equal(body.run,f.client.run);assert.equal(request.authorization,'Bearer oauth-access');}finally{await f.client.close();}});

test('Free accounts can use granted Cloud hours without gaining any Pro entitlement',async()=>{const f=fixture();f.client.fetch=async url=>Response.json(url.endsWith('/enroll')?{deviceCredential:'a'.repeat(64)}:url.endsWith('/cloud')?{canCloud:true,usage:{remainingSeconds:36000}}:{plan:'free',listeners:3,cloud:{available:true,canCloud:true,usage:{remainingSeconds:36000}}});try{assert.equal((await f.client.cloud('status')).ok,true);assert.equal(f.client.plan,'free');assert.equal(f.client.status().cloud.canCloud,true);assert.equal((await f.client.requirePro()).ok,false);f.account.identity=null;assert.equal(f.client.status().cloud,null);}finally{await f.client.close();}});

test('Free allowance stops on accepted audio time, not listener count, and sends a final usage report',async()=>{
 const f=fixture(),c=f.client,original=c.fetch;c.fetch=async(url,opt)=>{const res=await original(url,opt);if(url.endsWith('/enroll'))return res;return Response.json({...await res.json(),plan:'free',listeners:3,broadcast:{remainingSeconds:2,limitSeconds:54000}})};
 assert((await c.authorizeStart()).ok);c.audio(1,3,120000);assert(c.live);c.audio(1,3,120000);assert.equal(c.live,false);assert.equal(f.denied.length,1);await c.queue;
 const last=JSON.parse(f.requests.at(-1).body);assert.equal(last.live,false);assert.equal(last.totals.reduce((n,t)=>n+t.seconds,0),2);assert.equal(last.totals.reduce((n,t)=>n+t.listenerSeconds,0),6);
});


test('an active session conflict clears without another browser sign-in',async()=>{
 const {client}=fixture();
 const send=client.fetch;let otherSession=true;
 client.fetch=(url,options)=>otherSession&&JSON.parse(options.body).live
  ?Promise.resolve(Response.json({error:'Your account is already streaming in another session.'},{status:409}))
  :send(url,options);
 try{
  assert.equal((await client.authorizeStart()).status,409);
  assert.equal(client.status().reconnectRequired,false);
  otherSession=false;
  assert.equal((await client.authorizeStart()).ok,true);
 }finally{await client.close();}
});

test('replacing a revoked Mac registration waits for explicit Keychain approval',async()=>{
 const {client,account,secrets,advance,fail}=fixture();
 const openStore=client.storeFactory;
 const interactions=[];
 client.storeFactory=sub=>{
  const store=openStore(sub);
  return {...store,clear:async({interactive})=>{
   interactions.push(interactive);
   if(!interactive)throw Object.assign(Error('approval required'),{code:'SECURE_STORAGE_AUTH_REQUIRED'});
   return store.clear();
  }};
 };
 try{
  assert((await client.authorizeStart()).ok);
  const originalId=JSON.parse(secrets.get(account.identity.sub)).device;
  advance(15000);fail(403);
  await client.tick();
  assert.equal((await client.reconnectAfterSignIn({sub:account.identity.sub,status:403})).status,423);
  assert.deepEqual(interactions,[false]);
  assert.equal(JSON.parse(secrets.get(account.identity.sub)).device,originalId);
  assert.equal(client.status().deviceAccessRequired,true);
  await client.retryDeviceConnection();
  assert.deepEqual(interactions,[false,false,true]);
  assert.notEqual(JSON.parse(secrets.get(account.identity.sub)).device,originalId);
  assert.equal(client.status().deviceAccessRequired,false);
  assert.equal(client.status().deviceRemembered,true);
 }finally{await client.close();}
});
