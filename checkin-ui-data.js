// Reception or check-in adds external entrants; the full roster supplies statuses for DMP entrants.
function mergeCheckins(base,external,statusParticipants=external){
 const result=base.map(p=>({...p,id:p.id==null?null:String(p.id),confirmed:null,reception:null,entryConfirmed:null,checkedIn:null,entryStatus:null}));
 const ids=new Map(result.filter(p=>p.id!=null).map(p=>[p.id,p]));
 const keys=new Map(result.filter(p=>p.externalKey).map(p=>[p.externalKey,p]));
 for(const p of external){
  const old=p.id!=null?ids.get(String(p.id)):keys.get(p.externalKey);
  if(old)continue;
  const added={...p};result.push(added);if(p.id!=null)ids.set(String(p.id),added);keys.set(p.externalKey,added);
 }
 const statuses=new Map();
 for(const p of statusParticipants){
  const old=p.id!=null?ids.get(String(p.id)):keys.get(p.externalKey);
  if(!old)continue;
  const prior=statuses.get(old);
  // Conflicting reception/payment statuses cannot establish confirmation.
  statuses.set(old,prior ? {...p,confirmed:prior.confirmed===p.confirmed?p.confirmed:null} : p);
 }
 for(const [old,p] of statuses)Object.assign(old,{checkedIn:p.checkedIn,confirmed:p.confirmed,reception:p.confirmed,entryConfirmed:p.entryConfirmed,entryStatus:p.entryStatus,paid:p.paid,dropped:p.dropped});
 return result;
}
function predictionTargets(participants,confirmedOnly=false){return participants.filter(p=>!confirmedOnly||p.confirmed===true);}
if(typeof module!=='undefined')module.exports={mergeCheckins,predictionTargets};
