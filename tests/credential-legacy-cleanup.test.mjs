import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanupLegacyCredentials} from '../server/credential-legacy-cleanup.mjs';

test('cleanup addresses only the three legacy entries for the signed-in account',async()=>{
 const calls=[];
 const result=await cleanupLegacyCredentials({issuer:'https://example.invalid',clientId:'client',sub:'user_123',storeFactory:name=>({clear:async options=>calls.push({name,options})})});
 assert.equal(result.complete,true);
 assert.deepEqual(calls.map(item=>item.name),['client','client|custom-links','client|installation-v1|user_123']);
 assert(calls.every(item=>item.options.interactive===false));
 assert(!calls.some(item=>item.name.includes('vault-v2')));
});

test('cleanup reports Keychain denial without opening another prompt',async()=>{
 const calls=[];
 const result=await cleanupLegacyCredentials({issuer:'https://example.invalid',clientId:'client',sub:'user',storeFactory:name=>({clear:async options=>{calls.push(options);if(name==='client')throw Error('denied');}})});
 assert.equal(result.complete,false);assert.equal(calls.length,3);assert(calls.every(item=>item.interactive===false));
});
