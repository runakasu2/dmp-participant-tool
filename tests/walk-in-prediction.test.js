const {test}=require('node:test');
const assert=require('node:assert/strict');
const {normalizeId,extractFilters,effective,evaluate,eventKey}=require('../walk-in-prediction');
const people=ids=>ids.map(id=>({id:String(id),name:'Player '+id}));

test('Tokyo calendar date, inclusive presets, custom dates and stable key',()=>{
  assert.deepEqual(extractFilters({},'2025-12-21'),{scope:'all',period:'4',startDate:'2025-11-23',endDate:'2025-12-20',weekday:0,weekdayCount:4});
  assert.equal(extractFilters({scope:'shop',period:'8'},'2025-12-21').weekdayCount,8);
  assert.equal(extractFilters({period:'12'},'2025-12-21').weekdayCount,12);
  assert.equal(extractFilters({period:'custom',startDate:'2025-12-13',endDate:'2025-12-14'},'2025-12-21').weekdayCount,1);
  assert.throws(()=>extractFilters({period:'custom',startDate:'2025-02-30',endDate:'2025-12-14'},'2025-12-21'));
  assert.throws(()=>extractFilters({period:'custom',startDate:'2025-12-14',endDate:'2025-12-21'},'2025-12-21'));
  assert.throws(()=>extractFilters({scope:'series'},'2025-12-21'),{status:422});
  assert.deepEqual(eventKey({year:'2025',shopId:'1',eventId:'2',seq:'3'}),[2025,'1','2','3']);
});
test('numeric ID normalization, duplicate exclusion and return after withdrawal',()=>{
  assert.equal(normalizeId(' 00031 '),'31');
  assert.equal(normalizeId('0'),null);
  assert.equal(normalizeId('BYE'),null);
  assert.equal(normalizeId(Number.MAX_SAFE_INTEGER+1),null);
  const selection=people(['0002','2','3']);
  assert.deepEqual(effective(people(['02']),selection).map(p=>p.id),['3']);
  assert.deepEqual(effective(people([]),selection).map(p=>p.id),['2','3']);
});
test('recorded example, zero denominator, preliminary and failed results',()=>{
  const snapshot={registered:people(Array.from({length:52},(_,i)=>i+1)),effective:people(Array.from({length:12},(_,i)=>i+100))};
  const roster=people([...Array.from({length:50},(_,i)=>i+1),...Array.from({length:9},(_,i)=>i+100),201,202,203,204]);
  const complete=evaluate(snapshot,{status:'complete',roster});
  assert.deepEqual([complete.hitRate,complete.coverage.toFixed(1),complete.predicted,complete.actual,complete.difference,
    complete.hits.length,complete.absent.length,complete.unexpected.length],[75,'69.2',64,63,1,9,3,4]);
  const preliminary=evaluate(snapshot,{status:'incomplete',roster});
  assert.equal(preliminary.status,'provisional');
  assert.deepEqual(preliminary.absent,[]);
  assert.deepEqual(evaluate(snapshot,{status:'failed',roster}),{status:'incomplete'});
  assert.deepEqual(evaluate(null,{status:'complete',roster}),{status:'unconfirmed'});
  const empty=evaluate({registered:people([1]),effective:[]},{status:'complete',roster:people([1])});
  assert.equal(empty.hitRate,null);
  assert.equal(empty.coverage,null);
});
