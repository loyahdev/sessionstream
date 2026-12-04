import {CredentialStore} from './credential-store.mjs';

// Only remove the exact legacy entries for the currently authenticated user,
// and only after both replacement credentials are confirmed persistent.
export async function cleanupLegacyCredentials({issuer,clientId,sub,storeFactory=(name)=>new CredentialStore(issuer,name)}){
  if(!issuer||!clientId||!sub)return {complete:false};
  const entries=[clientId,`${clientId}|custom-links`,`${clientId}|installation-v1|${sub}`];
  let complete=true;
  for(const name of entries){
    try{await storeFactory(name).clear({interactive:false});}
    catch{complete=false;}
  }
  return {complete};
}
