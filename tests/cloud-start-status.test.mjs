import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudStartFailure} from '../server/cloud-start-status.mjs';

test('Cloud startup reports the actual failure instead of asking everyone to buy hours',()=>{
 assert.equal(cloudStartFailure({ok:true,configured:true,canCloud:true}),null);
 assert.deepEqual(cloudStartFailure({ok:true,configured:false,canCloud:true}),{status:503,error:'Cloud streaming is temporarily unavailable. Please try again later.'});
 assert.deepEqual(cloudStartFailure({ok:true,configured:true,canCloud:false}),{status:402,error:'Your Cloud listener-hours are unavailable or exhausted. Check your account.'});
 assert.deepEqual(cloudStartFailure({ok:false,status:503,error:'Account unavailable'}),{status:503,error:'Account unavailable'});
});
