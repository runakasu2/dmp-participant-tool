const day = 86400000;
function problem(status, message) {
  return Object.assign(new Error(message), {status});
}
function normalizeId(input) {
  if (typeof input !== 'string' && !Number.isSafeInteger(input)) return null;
  const value=String(input).trim();
  return /^\d{1,50}$/.test(value) ? value.replace(/^0+/, '') || null : null;
}
function dateNumber(value) {
  if (typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value ? time : NaN;
}
function formatDate(time) { return new Date(time).toISOString().slice(0,10); }
function triple(input) {
  const values=[input?.shopId,input?.eventId,input?.seq].map(value=>
    Number.isSafeInteger(value)&&value>=0 ? String(value) : value);
  if (!values.every(value=>typeof value==='string' && value.length<=100 && /^[A-Za-z0-9_-]+$/.test(value))) {
    throw problem(400,'大会識別子が不正です。');
  }
  return values;
}
function eventKey(input) {
  const year=String(input?.year ?? '');
  if (!/^\d{4}$/.test(year) || Number(year)<1900) throw problem(400,'開催年を指定してください。');
  return [Number(year),...triple(input)];
}
function extractFilters(input,eventDate) {
  const scope=input?.scope ?? 'all', period=String(input?.period ?? '4');
  if (scope==='series') throw problem(422,'保存データに検証済みの大会シリーズ識別子がありません。');
  if (!['all','shop'].includes(scope)||!['4','8','12','custom'].includes(period)) throw problem(400,'抽出条件が不正です。');
  const target=dateNumber(eventDate);
  if (!Number.isFinite(target)) throw problem(409,'対象大会の開催日を確認できません。');
  const weekday=new Date(target).getUTCDay();
  const begin=period==='custom'?dateNumber(input?.startDate):target-7*Number(period)*day;
  const end=period==='custom'?dateNumber(input?.endDate):target-day;
  if (!Number.isFinite(begin)||!Number.isFinite(end)||begin>end||end>=target) {
    throw problem(400,'開始日・終了日は開催日前の有効な期間を指定してください。');
  }
  const first=begin+((weekday-new Date(begin).getUTCDay()+7)%7)*day;
  const weekdayCount=first>end?0:Math.floor((end-first)/(7*day))+1;
  return {scope,period,startDate:formatDate(begin),endDate:formatDate(end),weekday,weekdayCount};
}
function keyPlayers(rows) {
  const people=new Map();
  for (const row of rows) {
    const id=normalizeId(row.id);
    if(id&&!people.has(id)) people.set(id,{id,name:row.name});
  }
  return people;
}
function effective(registered, selected) {
  const e=keyPlayers(registered);
  return [...keyPlayers(selected).values()].filter(p=>!e.has(p.id));
}
function evaluate(snapshot, result) {
  if (!snapshot) return {status:'unconfirmed'};
  if (!['complete','incomplete'].includes(result?.status)||!result.roster?.length) return {status:'incomplete'};
  const e=keyPlayers(snapshot.registered), w=keyPlayers(snapshot.effective), r=keyPlayers(result.roster);
  const hits=[...w.values()].filter(p=>r.has(p.id));
  const absent=[...w.values()].filter(p=>!r.has(p.id));
  const outside=[...r.values()].filter(p=>!e.has(p.id));
  const unexpected=outside.filter(p=>!w.has(p.id));
  const ratio=denominator=>denominator ? hits.length/denominator*100 : null;
  return {status:result.status==='complete'?'complete':'provisional',hits,absent:result.status==='complete'?absent:[],unexpected,hitRate:ratio(w.size),coverage:ratio(outside.length),
    predicted:e.size+w.size,actual:r.size,difference:e.size+w.size-r.size};
}
module.exports={problem,normalizeId,dateNumber,triple,eventKey,extractFilters,keyPlayers,effective,evaluate};
