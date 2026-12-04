// A single OS-protected item stores related credentials. The caller never logs
// its contents. Legacy items use different keys and are not read implicitly.
export class CredentialVault {
  constructor(store){this.store=store;this.queue=Promise.resolve();}
  serial(work){const result=this.queue.then(work);this.queue=result.catch(()=>{});return result;}
  async load(options){
    const raw=await this.store.read(options);
    if(!raw)return {};
    const data=JSON.parse(raw);
    if(!data||data.version!==1||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries)||Object.values(data.entries).some(value=>typeof value!=='string'))throw Error('Invalid saved SessionStream credentials.');
    return Object.assign(Object.create(null),data.entries);
  }
  entry(key){
    if(typeof key!=='string'||!/^[a-zA-Z0-9:_-]{1,160}$/.test(key)||['__proto__','constructor','prototype'].includes(key))throw Error('Invalid credential name.');
    return {
      read:options=>this.serial(async()=>{const entries=await this.load(options);return Object.hasOwn(entries,key)?entries[key]:null;}),
      write:(value,options)=>this.serial(async()=>{if(typeof value!=='string')throw Error('Invalid credential value.');const entries=await this.load(options);entries[key]=value;await this.store.write(JSON.stringify({version:1,entries}),options);}),
      clear:options=>this.serial(async()=>{const entries=await this.load(options);if(!Object.hasOwn(entries,key))return;delete entries[key];if(Object.keys(entries).length)await this.store.write(JSON.stringify({version:1,entries}),options);else await this.store.clear(options);})
    };
  }
}
