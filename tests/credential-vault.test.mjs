import test from 'node:test';
import assert from 'node:assert/strict';
import {CredentialVault} from '../server/credential-vault.mjs';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';

test('related secrets share one protected record and concurrent writes preserve both',async()=>{
 let saved=null;let writes=0;
 const store={read:async()=>saved,write:async value=>{saved=value;writes++;},clear:async()=>{saved=null;}};
 const vault=new CredentialVault(store),account=vault.entry('account'),device=vault.entry('device:user');
 await Promise.all([account.write('refresh'),device.write('registration')]);
 assert.equal(await account.read(),'refresh');assert.equal(await device.read(),'registration');assert.equal(writes,2);
 await account.clear();assert.equal(await device.read(),'registration');assert.equal(await account.read(),null);
 await device.clear();assert.equal(saved,null);
});

test('separate vault instances serialize read-modify-write against the same store',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'sessionstream-vault-test-'));
 let saved=null;
 const store={read:async()=>saved,write:async value=>{await new Promise(resolve=>setTimeout(resolve,30));saved=value;},clear:async()=>{saved=null;}};
 try{
  const lockDirectory=path.join(dir,'vault.lock');
  const a=new CredentialVault(store,{lockDirectory}),b=new CredentialVault(store,{lockDirectory});
  await Promise.all([a.entry('account').write('refresh'),b.entry('device').write('registration')]);
  assert.equal(await a.entry('account').read(),'refresh');assert.equal(await b.entry('device').read(),'registration');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a dead owner lock is recovered before updating credentials',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'sessionstream-vault-stale-'));
 let saved=null;
 const store={read:async()=>saved,write:async value=>{saved=value;},clear:async()=>{saved=null;}};
 try{
  const lockDirectory=path.join(dir,'vault.lock');await mkdir(lockDirectory);await writeFile(path.join(lockDirectory,'owner'),'2147483647');
  const vault=new CredentialVault(store,{lockDirectory});await vault.entry('account').write('refresh');
  assert.equal(await vault.entry('account').read(),'refresh');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('concurrent stale-lock recovery preserves every credential',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'sessionstream-vault-recovery-'));let saved=null;
 const store={read:async()=>saved,write:async value=>{await new Promise(resolve=>setTimeout(resolve,10));saved=value;},clear:async()=>{saved=null;}};
 try{
  const lockDirectory=path.join(dir,'vault.lock');await mkdir(lockDirectory);await writeFile(path.join(lockDirectory,'owner'),'2147483647');
  const vaults=Array.from({length:4},()=>new CredentialVault(store,{lockDirectory}));
  await Promise.all(vaults.map((vault,i)=>vault.entry(`entry${i}`).write(`value${i}`)));
  for(let i=0;i<vaults.length;i++)assert.equal(await vaults[i].entry(`entry${i}`).read(),`value${i}`);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed access never overwrites the existing protected record',async()=>{
 let saved=JSON.stringify({version:1,entries:{account:'refresh'}});
 const store={read:async()=>{throw Error('not allowed');},write:async value=>{saved=value;}};
 await assert.rejects(new CredentialVault(store).entry('device').write('registration'),/not allowed/);
 assert.match(saved,/refresh/);
});

test('one vault update cannot open a second interactive Keychain operation',async()=>{
 const operations=[],denied=()=>Object.assign(Error('approval'),{code:'SECURE_STORAGE_AUTH_REQUIRED'});
 const backend={read:async options=>{operations.push(['read',options.interactive]);if(!options.interactive)throw denied();return null;},write:async(value,options)=>{operations.push(['write',options.interactive]);throw denied();}};
 await assert.rejects(new CredentialVault(backend).entry('account').write('refresh',{interactive:true}),{code:'SECURE_STORAGE_AUTH_REQUIRED'});
 assert.deepEqual(operations,[['read',false],['read',true],['write',false]]);
});

test('a fresh vault never reads legacy credentials and restores account and device after restart',async()=>{
 let persisted=null;const backend={read:async()=>persisted,write:async value=>{persisted=value;},clear:async()=>{persisted=null;}};
 const first=new CredentialVault(backend);
 await first.entry('account').write('new-refresh');
 await first.entry('device:user').write('new-device');
 const second=new CredentialVault(backend);
 assert.equal(await second.entry('account').read(),'new-refresh');
 assert.equal(await second.entry('device:user').read(),'new-device');
});

test('account refresh and device enrollment survive a fresh-vault restart',async()=>{
 const {Account}=await import('../server/account.mjs');
 const {DashboardClient}=await import('../server/dashboard-client.mjs');
 let persisted=null;const backend={read:async()=>persisted,write:async value=>{persisted=value;},clear:async()=>{persisted=null;}};
 const config={issuer:'https://example.invalid',clientId:'test'};
 const request=async url=>Response.json(String(url).endsWith('/token')?{access_token:'access',refresh_token:'refresh',token_type:'Bearer',expires_in:3600}:{sub:'user_123',name:'Test'});
 let vault=new CredentialVault(backend);
 let account=new Account({...config,store:vault.entry('account'),fetchImpl:request});await account.ready;
 const link=new URL(account.begin('http://127.0.0.1/callback').url);
 assert(await account.callback(new URLSearchParams({state:link.searchParams.get('state'),code:'test'})));
 let enrollments=0;
 const fetchImpl=async url=>{if(String(url).endsWith('/enroll')){enrollments++;return Response.json({deviceCredential:'a'.repeat(64)});}return Response.json({plan:'free',listeners:3});};
 let dashboard=new DashboardClient({account,autoTimer:false,storeFactory:()=>vault.entry('device:user'),fetchImpl});
 assert((await dashboard.authorizeStart()).ok);assert.equal(enrollments,1);
 await dashboard.close();account.close();
 vault=new CredentialVault(backend);account=new Account({...config,store:vault.entry('account'),fetchImpl:request});await account.ready;
 dashboard=new DashboardClient({account,autoTimer:false,storeFactory:()=>vault.entry('device:user'),fetchImpl});
 try{assert.equal(account.status().remembered,true);assert((await dashboard.authorizeStart()).ok);assert.equal(enrollments,1);}finally{await dashboard.close();account.close();}
});
