import test from 'node:test';
import assert from 'node:assert/strict';
import {CredentialVault} from '../server/credential-vault.mjs';

test('related secrets share one protected record and concurrent writes preserve both',async()=>{
 let saved=null;let writes=0;
 const store={read:async()=>saved,write:async value=>{saved=value;writes++;},clear:async()=>{saved=null;}};
 const vault=new CredentialVault(store),account=vault.entry('account'),device=vault.entry('device:user');
 await Promise.all([account.write('refresh'),device.write('registration')]);
 assert.equal(await account.read(),'refresh');assert.equal(await device.read(),'registration');assert.equal(writes,2);
 await account.clear();assert.equal(await device.read(),'registration');assert.equal(await account.read(),null);
 await device.clear();assert.equal(saved,null);
});

test('failed access never overwrites the existing protected record',async()=>{
 let saved=JSON.stringify({version:1,entries:{account:'refresh'}});
 const store={read:async()=>{throw Error('not allowed');},write:async value=>{saved=value;}};
 await assert.rejects(new CredentialVault(store).entry('device').write('registration'),/not allowed/);
 assert.match(saved,/refresh/);
});
