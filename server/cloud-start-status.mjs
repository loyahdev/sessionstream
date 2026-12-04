// Distinguish an unavailable service from an exhausted allowance. These
// conditions are independent: a customer can have hours while SFU is offline.
export function cloudStartFailure(status){
  if(!status?.ok)return {status:status?.status>=400?status.status:503,error:status?.error||'Cloud account status is unavailable. Try again.'};
  if(!status.configured)return {status:503,error:'Cloud streaming is temporarily unavailable. Please try again later.'};
  if(!status.canCloud)return {status:402,error:'Your Cloud listener-hours are unavailable or exhausted. Check your account.'};
  return null;
}
