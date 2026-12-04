import {mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {CredentialStore} from './credential-store.mjs';
import {runtimeStateDirectory} from './platform.mjs';

// A single OS-protected item stores related credentials. The caller never logs
// its contents. Legacy items use different keys and are not read implicitly.
export class CredentialVault {
  constructor(store,{lockDirectory}={}){this.store=store;this.queue=Promise.resolve();this.lockDirectory=lockDirectory;}
  serial(work){const result=this.queue.then(()=>this.lockDirectory?this.withLock(work):work());this.queue=result.catch(()=>{});return result;}
  async withLock(work){
    const lock=this.lockDirectory;
    await mkdir(path.dirname(lock),{recursive:true,mode:0o700});
    const deadline=Date.now()+15000;
    for(;;){
      try{
        await mkdir(lock,{mode:0o700});
        try{await writeFile(path.join(lock,'owner'),String(process.pid),{mode:0o600});}catch(error){await rm(lock,{recursive:true,force:true});throw error;}
        break;
      }catch(error){
        if(error.code!=='EEXIST')throw error;
        // A sibling guard serializes recovery. Recheck the owner after taking
        // it so another contender cannot remove a newly acquired lock.
        const stale=async()=>{try{const pid=Number(await readFile(path.join(lock,'owner'),'utf8'));if(Number.isSafeInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(e){return e.code==='ESRCH';}}}catch(e){if(e.code==='ENOENT'){try{return Date.now()-(await stat(lock)).mtimeMs>60000;}catch{}}}return false;};
        if(await stale()){
          const recovery=lock+'.recovery';
          try{await mkdir(recovery,{mode:0o700});try{if(await stale())await rm(lock,{recursive:true,force:true});}finally{await rm(recovery,{recursive:true,force:true});}continue;}
          catch(e){if(!['EEXIST','ENOENT'].includes(e.code))throw e;}
        }
        if(Date.now()>=deadline)throw Error('Credential storage is busy. Try again.');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    try{return await work();}finally{await rm(lock,{recursive:true,force:true});}
  }
  access(options){
    let prompted=false;
    return async(method,value)=>{
      const call=interactive=>method==='write'?this.store.write(value,{interactive}):this.store[method]({interactive});
      try{return await call(false);}catch(error){
        if(!options?.interactive||prompted||error.code!=='SECURE_STORAGE_AUTH_REQUIRED')throw error;
        prompted=true;return call(true);
      }
    };
  }
  async load(access){
    const raw=await access('read');
    if(!raw)return {};
    const text=raw.startsWith('z:')?inflateRawSync(Buffer.from(raw.slice(2),'base64'),{maxOutputLength:65536}).toString('utf8'):raw;
    const data=JSON.parse(text);
    if(!data||data.version!==1||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries)||Object.values(data.entries).some(value=>typeof value!=='string'))throw Error('Invalid saved SessionStream credentials.');
    return Object.assign(Object.create(null),data.entries);
  }
  entry(key){
    if(typeof key!=='string'||!/^[a-zA-Z0-9:_-]{1,160}$/.test(key)||['__proto__','constructor','prototype'].includes(key))throw Error('Invalid credential name.');
    return {
      read:options=>this.serial(async()=>{const access=this.access(options),entries=await this.load(access);return Object.hasOwn(entries,key)?entries[key]:null;}),
      write:(value,options)=>this.serial(async()=>{if(typeof value!=='string')throw Error('Invalid credential value.');const access=this.access(options),entries=await this.load(access);entries[key]=value;await this.save(entries,access);}),
      clear:options=>this.serial(async()=>{const access=this.access(options),entries=await this.load(access);if(!Object.hasOwn(entries,key))return;delete entries[key];if(Object.keys(entries).length)await this.save(entries,access);else await access('clear');})
    };
  }
  async save(entries,access){
    const plain=JSON.stringify({version:1,entries});
    if(Buffer.byteLength(plain)>65536)throw Error('Saved credentials are too large.');
    const compressed='z:'+deflateRawSync(plain).toString('base64');
    await access('write',compressed.length<plain.length?compressed:plain);
  }
}

export function createCredentialVault({issuer,clientId},options={}){
  const name=createHash('sha256').update(`${issuer}\n${clientId}`).digest('hex');
  const store=options.store||new CredentialStore(issuer,`${clientId}|vault-v2`);
  const lockDirectory=options.lockDirectory||path.join(runtimeStateDirectory(),`credential-v2-${name}.lock`);
  return new CredentialVault(store,{lockDirectory});
}

export const deviceCredentialKey=sub=>'device:'+createHash('sha256').update(String(sub)).digest('hex');
