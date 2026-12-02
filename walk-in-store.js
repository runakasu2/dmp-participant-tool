const {transaction}=require('./auth-store');
const {problem,normalizeId,dateNumber,triple,eventKey,extractFilters,keyPlayers,effective,evaluate}=require('./walk-in-prediction');
const matchKey='event_year=$1 AND shop_id=$2 AND event_id=$3 AND seq=$4';
const validIdentity = column => `CASE WHEN btrim(${column}) ~ '^[0-9]{1,50}$' THEN NULLIF(ltrim(btrim(${column}),'0'),'') END`;

async function lock(db, key) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('walk-in:'||$1,0))",[JSON.stringify(key)]);
}

const nonPlayer = /^(?:bye(?:\s*[（(].*)?|不戦勝)$/iu;
function rosterIsUsable(rows) {
  return rows.every(row=>typeof row.name==='string' &&
    (nonPlayer.test(row.name.trim()) || (normalizeId(row.id) && row.name.trim() && row.name.length<=100)));
}

function cleanRoster(rows) {
  return [...keyPlayers(rows).values()].filter(row=>typeof row.name==='string' && row.name.trim().length>0 && row.name.length<=100 && !nonPlayer.test(row.name.trim()))
    .map(row=>({...row,name:row.name.trim()}));
}

async function beginRoster(pool, key) {
  return transaction(pool,async db=>{
    await lock(db,key);
    const {rows}=await db.query(`INSERT INTO walk_in_roster_attempts(shop_id,event_id,seq,revision,status)
      VALUES ($1,$2,$3,1,'pending') ON CONFLICT(shop_id,event_id,seq)
      DO UPDATE SET revision=walk_in_roster_attempts.revision+1,status='pending' RETURNING revision`,key);
    return rows[0].revision;
  });
}

async function finishRoster(pool, key, revision, data) {
  return transaction(pool,async db=>{
    await lock(db,key);
    const {rowCount}=await db.query(`UPDATE walk_in_roster_attempts SET status=$5
      WHERE shop_id=$1 AND event_id=$2 AND seq=$3 AND revision=$4 AND status='pending'`,
      [...key,revision,data?'ready':'failed']);
    if (!rowCount || !data) return;
    const year=Number(data.eventDate.slice(0,4));
    await db.query(`INSERT INTO walk_in_predictions(event_year,shop_id,event_id,seq,event_date,format,roster,roster_revision)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(event_year,shop_id,event_id,seq)
      DO UPDATE SET event_date=EXCLUDED.event_date,format=EXCLUDED.format,roster=EXCLUDED.roster,
        roster_revision=EXCLUDED.roster_revision,roster_at=clock_timestamp()`,
      [year,...key,data.eventDate,data.format,JSON.stringify(cleanRoster(data.participants)),revision]);
  });
}

async function recordResult(db, key, observedAt, resultRows, status) {
  if (!key) return;
  await lock(db,key.slice(1));
  const roster=cleanRoster(resultRows);
  const usable=status==='incomplete' && !rosterIsUsable(resultRows) ? 'failed' : status;
  await db.query(`INSERT INTO walk_in_official_results(event_year,shop_id,event_id,seq,observed_at,seen_results,status,roster)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(event_year,shop_id,event_id,seq) DO UPDATE SET
    seen_results=walk_in_official_results.seen_results OR EXCLUDED.seen_results,
    observed_at=GREATEST(walk_in_official_results.observed_at,EXCLUDED.observed_at),
    status=CASE WHEN walk_in_official_results.observed_at<=EXCLUDED.observed_at THEN EXCLUDED.status ELSE walk_in_official_results.status END,
    roster=CASE WHEN walk_in_official_results.observed_at<=EXCLUDED.observed_at THEN EXCLUDED.roster ELSE walk_in_official_results.roster END,
    verified_at=CASE WHEN walk_in_official_results.observed_at<=EXCLUDED.observed_at THEN NULL ELSE walk_in_official_results.verified_at END,
    verified_by=CASE WHEN walk_in_official_results.observed_at<=EXCLUDED.observed_at THEN NULL ELSE walk_in_official_results.verified_by END`,
    [...key,observedAt,roster.length>0,usable,JSON.stringify(roster)]);
}

async function markResultSeen(pool,input,rows) {
  if (!cleanRoster(rows).length) return;
  let key;
  try { key=eventKey(input); }
  catch (error) { if(error.status===400)return;throw error; }
  await transaction(pool,async db=>{
    await lock(db,key.slice(1));
    // A results viewer can see the official page, but only an editor can replace the comparison roster.
    await db.query(`INSERT INTO walk_in_official_results(event_year,shop_id,event_id,seq,observed_at,seen_results,status)
      VALUES($1,$2,$3,$4,'-infinity',true,'incomplete')
      ON CONFLICT(event_year,shop_id,event_id,seq) DO UPDATE SET seen_results=true`,key);
  });
}

async function failResultLookup(pool,key) {
  await transaction(pool,async db=>{
    await lock(db,key);
    await db.query(`UPDATE walk_in_official_results SET status='failed',verified_at=NULL,verified_by=NULL
      WHERE shop_id=$1 AND event_id=$2 AND seq=$3 AND status<>'pending'`,key);
  });
}

async function loadEvent(db,key) {
  const {rows}=await db.query(`SELECT w.*,w.event_date::text AS date,
    CASE WHEN a.revision=w.roster_revision THEN a.status ELSE coalesce(NULLIF(a.status,'ready'),'failed') END AS roster_status
    FROM walk_in_predictions w LEFT JOIN walk_in_roster_attempts a USING(shop_id,event_id,seq)
    WHERE w.event_year=$1 AND w.shop_id=$2 AND w.event_id=$3 AND w.seq=$4`,key);
  if(!rows.length)throw problem(404,'保存済みの参加表明者がありません。対象大会の参加表明者を正常に取得してください。');
  return rows[0];
}

async function loadCandidates(db,event,filters,{search='',ids=null,offset=0,limit=51}={}) {
  // A result row is an observed participant. Rank null is a valid unranked player.
  const {rows}=await db.query(`WITH past AS (
    SELECT ${validIdentity('p.dmp_id')} AS id,p.handle_name AS name,e.id AS event_record,e.event_date
    FROM event_results r JOIN events e ON e.id=r.event_record_id JOIN players p ON p.id=r.player_id
    WHERE e.event_date BETWEEN $1::date AND $2::date AND extract(dow FROM e.event_date)=$3
      AND ($4::text IS NULL OR e.shop_id=$4) AND p.handle_name !~* '^[[:space:]　]*(bye([[:space:]　]*[（(].*)?|不戦勝)[[:space:]　]*$'
  ), grouped AS (
    SELECT id,(array_agg(name ORDER BY event_date DESC,event_record DESC,name))[1] AS name,
      count(DISTINCT event_record)::int AS "eventCount",
      count(DISTINCT event_date)::int AS "weekCount",max(event_date)::text AS "lastDate"
    FROM past WHERE id IS NOT NULL GROUP BY id
  )
  SELECT g.*,count(*) OVER()::int AS total,deck.deck_name AS "latestDeck"
  FROM grouped g LEFT JOIN LATERAL (
    SELECT h.deck_name FROM deck_history h JOIN players p ON p.id=h.player_id
    LEFT JOIN events e ON e.shop_id=h.shop_id AND e.event_id=h.event_id AND e.seq=h.seq
    WHERE ${validIdentity('p.dmp_id')}=g.id AND coalesce(h.event_date,e.event_date)<$5::date
      AND nullif(btrim(h.deck_name),'') IS NOT NULL
    ORDER BY coalesce(h.event_date,e.event_date) DESC,h.created_at DESC NULLS LAST,h.id DESC LIMIT 1
  ) deck ON true
  WHERE ($6::text[] IS NULL OR g.id=ANY($6)) AND NOT(g.id=ANY($7::text[]))
    AND ($8='' OR strpos(lower(g.name),lower($8))>0 OR strpos(g.id,$11)>0)
  ORDER BY g."weekCount" DESC,g."eventCount" DESC,g."lastDate" DESC,length(g.id),g.id
  LIMIT $9 OFFSET $10`, [filters.startDate,filters.endDate,filters.weekday,filters.scope==='shop'?event.shop_id:null,
    event.date,ids,[...keyPlayers(event.roster).keys()],search,limit,offset,normalizeId(search)||search]);
  return rows;
}

async function selectedPlayers(db,ids) {
  if (!ids.length) return [];
  const {rows}=await db.query(`SELECT DISTINCT ON (id) ${validIdentity('p.dmp_id')} AS id,p.handle_name AS name
    FROM players p WHERE ${validIdentity('p.dmp_id')}=ANY($1::text[])
    ORDER BY id,p.updated_at DESC NULLS LAST,p.id DESC`,[ids]);
  const known=keyPlayers(rows);
  return ids.map(id=>known.get(id) || {id,name:'HN未取得'});
}

async function validSelection(db, input, event) {
  if (!Array.isArray(input)||input.length>2000||input.some(id=>typeof id!=='string'||!normalizeId(id))) {
    throw problem(400,'選択したDMP IDが不正です。');
  }
  const ids=[...new Set(input.map(normalizeId))];
  if (!ids.length) return ids;
  const {rows}=await db.query(`SELECT DISTINCT ${validIdentity('p.dmp_id')} AS id
    FROM event_results r JOIN events e ON e.id=r.event_record_id JOIN players p ON p.id=r.player_id
    WHERE e.event_date<$1::date AND ${validIdentity('p.dmp_id')}=ANY($2::text[])
      AND p.handle_name !~* '^[[:space:]　]*(bye([[:space:]　]*[（(].*)?|不戦勝)[[:space:]　]*$'`,[event.date,ids]);
  const known=new Set([...rows.map(row=>row.id),...event.selected_ids]);
  if(ids.some(id=>!known.has(id)))throw problem(400,'過去の実参加を確認できない選手が含まれています。');
  return ids;
}

async function predictionsFor(db, event, players, predictDeck) {
  if (!players.length) return [];
  const ids=players.map(player=>player.id);
  const [history, manual]=await Promise.all([
    db.query(`WITH dated AS (
      SELECT ${validIdentity('p.dmp_id')} AS id,h.deck_name,
        coalesce(h.event_date,e.event_date) AS date,h.created_at,h.id AS history_id,
        h.shop_id,h.event_id,h.seq
      FROM deck_history h JOIN players p ON p.id=h.player_id
      LEFT JOIN events e ON e.shop_id=h.shop_id AND e.event_id=h.event_id AND e.seq=h.seq
      WHERE ${validIdentity('p.dmp_id')}=ANY($1::text[]) AND coalesce(h.event_date,e.event_date)<$2::date
        AND ($3::text IS NULL OR e.format=$3) AND h.shop_id IS NOT NULL AND h.seq IS NOT NULL
    ), latest AS (
      SELECT DISTINCT ON (id,shop_id,event_id,seq,extract(year FROM date)) *
      FROM dated ORDER BY id,shop_id,event_id,seq,extract(year FROM date),created_at DESC NULLS LAST,history_id DESC
    ), ranked AS (
      SELECT id,deck_name,row_number() OVER(PARTITION BY id ORDER BY date DESC,shop_id,event_id,seq) AS number
      FROM latest WHERE nullif(btrim(deck_name),'') IS NOT NULL
    ) SELECT id,deck_name FROM ranked WHERE number<=3 ORDER BY id,number`, [ids,event.date,event.format]),
    db.query(`SELECT DISTINCT ON (id) ${validIdentity('p.dmp_id')} AS id,x.manual_deck_id,d.name AS deck_name
      FROM event_deck_predictions x JOIN players p ON p.id=x.player_id JOIN events e ON e.id=x.event_record_id
      LEFT JOIN decks d ON d.id=x.manual_deck_id
      WHERE e.shop_id=$1 AND e.event_id=$2 AND e.seq=$3 AND e.event_date=$4::date
        AND ${validIdentity('p.dmp_id')}=ANY($5::text[])
      ORDER BY id,x.updated_at DESC,p.id DESC`, [event.shop_id,event.event_id,event.seq,event.date,ids])
  ]);
  const groups=new Map(), overrides=new Map(manual.rows.map(row=>[row.id,row]));
  for (const row of history.rows) {
    if (!groups.has(row.id)) groups.set(row.id,[]);
    groups.get(row.id).push({deckName:row.deck_name});
  }
  return players.map(player=>({...player,prediction:predictDeck(groups.get(player.id)||[],overrides.get(player.id))}));
}

function installWalkInRoutes(app,pool,{predictDeck,getDeckCatalog,fetchEventDetail}) {
  function handle(fn) {
    return async (req,res)=>{
      try{res.json({success:true,...await fn(req)});}
      catch(error){
        if(!error.status)console.error('当日枠予想:',error.code||error.name);
        res.status(error.status||500).json({success:false,error:error.status?error.message:'当日枠予想を処理できませんでした。'});
      }
    };
  }
  async function state(db,key,event,req) {
    const selected=await selectedPlayers(db,event.selected_ids);
    const walk=await predictionsFor(db,event,effective(event.roster,selected),predictDeck);
    const [confirmed, result, legacy, metadata]=await Promise.all([
      db.query(`SELECT id,confirmed_at,roster_at,snapshot,confirmed_by FROM walk_in_confirmations
        WHERE ${matchKey} ORDER BY id DESC LIMIT 1`,key),
      db.query(`SELECT status,seen_results,roster,verified_at,observed_at,
        CASE WHEN isfinite(observed_at) THEN extract(epoch FROM observed_at)::text END AS revision FROM walk_in_official_results WHERE ${matchKey}`,key),
      db.query(`SELECT 1 FROM event_results r JOIN events e ON e.id=r.event_record_id
        WHERE extract(year FROM e.event_date)=$1 AND e.shop_id=$2 AND e.event_id=$3 AND e.seq=$4 LIMIT 1`,key),
      db.query('SELECT event_name FROM events WHERE extract(year FROM event_date)=$1 AND shop_id=$2 AND event_id=$3 AND seq=$4',key)
    ]);
    const latest=confirmed.rows[0], observed=result.rows[0];
    const canReadRoster=req.can('participants')||req.can('prediction');
    const blocked=Boolean(legacy.rowCount||observed?.seen_results||observed?.status==='pending');
    const snapshot=latest?.snapshot;
    return {eventDate:event.date,eventName:metadata.rows[0]?.event_name||null,format:event.format,filters:event.filters||extractFilters({},event.date),version:event.version,
      rosterRevision:event.roster_revision,rosterAt:event.roster_at,rosterStatus:event.roster_status,canConfirm:!blocked&&event.roster_status==='ready',
      updatedAt:event.updated_at,selected,walk,
      ...(canReadRoster?{registered:req.can('prediction')?await predictionsFor(db,event,event.roster,predictDeck):event.roster}:{}),
      ...(req.can('prediction')?{decks:(await getDeckCatalog(db)).rows.map(({usage_count,...deck})=>deck)}:{}),
      confirmation:latest?{id:latest.id,confirmedAt:latest.confirmed_at,rosterAt:latest.roster_at,
        filters:snapshot.filters,selected:snapshot.selected,effective:snapshot.effective,
        ...(canReadRoster?{registered:snapshot.registered.map(p=>req.can('prediction')?p:{id:p.id,name:p.name})}:{})}:null,
      verification:req.can('results')?evaluate(snapshot,legacy.rowCount?observed:null):{status:'restricted'},
      resultCheck:req.can('results',true)&&legacy.rowCount&&observed?.status==='incomplete'&&observed.roster.length>0 ?
        {revision:observed.revision,count:observed.roster.length,observedAt:observed.observed_at,roster:observed.roster}:null
    };
  }
  app.get('/api/walk-in/event',handle(async req=>{
    const keys=triple(req.query);
    const {rows}=await pool.query(`SELECT event_year AS year FROM walk_in_predictions WHERE shop_id=$1 AND event_id=$2 AND seq=$3
      UNION SELECT extract(year FROM event_date)::int FROM events WHERE shop_id=$1 AND event_id=$2 AND seq=$3 AND event_date IS NOT NULL`,keys);
    if(rows.length===1)return {year:rows[0].year};
    if(rows.length>1)return {year:null};
    let detail;
    try {
      detail=await fetchEventDetail('https://www.dmp-ranking.com/event.asp?'+new URLSearchParams({
        ShopID:keys[0],EventID:keys[1],Seq:keys[2]
      }));
    } catch {
      return {year:null};
    }
    return {year:eventKey({year:detail.year,shopId:keys[0],eventId:keys[1],seq:keys[2]})[0]};
  }));
  app.get('/api/walk-in',handle(req=>transaction(pool,async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const key=eventKey(req.query);
    return state(db,key,await loadEvent(db,key),req);
  })));
  app.get('/api/walk-in/candidates',handle(req=>transaction(pool,async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const event=await loadEvent(db,eventKey(req.query));
    const filters=extractFilters(req.query,event.date);
    const search=req.query.search??'',page=Number(req.query.page??1);
    if(typeof search!=='string'||search.length>100||!Number.isSafeInteger(page)||page<1||page>1000) {
      throw problem(400,'検索条件が不正です。');
    }
    const rows=await loadCandidates(db,event,filters,{search:search.trim(),offset:(page-1)*50});
    return {filters,candidates:rows.slice(0,50).map(({total,...candidate})=>candidate),total:rows[0]?.total||0,page,more:rows.length>50};
  })));
  app.put('/api/walk-in',handle(req=>transaction(pool,async db=>{
    const key=eventKey(req.body);
    await lock(db,key.slice(1));
    const event=await loadEvent(db,key);
    if(req.body.version!==event.version)throw problem(409,'他の利用者が更新しました。再表示して選択を確認してください。');
    const filters=extractFilters(req.body.filters,event.date);
    const ids=await validSelection(db,req.body.selectedIds,event);
    const {rows:[row]}=await db.query(`UPDATE walk_in_predictions SET selected_ids=$5,filters=$6,version=version+1,
      updated_at=clock_timestamp(),updated_by=$7 WHERE ${matchKey} RETURNING version`,
      [...key,ids,JSON.stringify(filters),req.auth.id]);
    await req.auditMutation(db);
    return row;
  })));
  app.post('/api/walk-in/confirm',handle(req=>transaction(pool,async db=>{
    const key=eventKey(req.body);
    await lock(db,key.slice(1));
    const event=await loadEvent(db,key);
    if(event.roster_status!=='ready'||req.body.rosterRevision!==event.roster_revision)throw problem(409,'参加表明者の取得状況が変わりました。正常に再取得してから確定してください。');
    if(req.body.version!==event.version)throw problem(409,'保存版が変わりました。再表示してください。');
    const observed=await db.query(`SELECT 1 FROM walk_in_official_results WHERE ${matchKey} AND (seen_results OR status='pending')
      UNION ALL SELECT 1 FROM event_results r JOIN events e ON e.id=r.event_record_id
      WHERE extract(year FROM e.event_date)=$1 AND e.shop_id=$2 AND e.event_id=$3 AND e.seq=$4 LIMIT 1`,key);
    if(observed.rowCount)throw problem(409,'大会結果が取得済み、または取得中です。予想を確定できません。');
    const selected=await selectedPlayers(db,event.selected_ids);
    const e=[...keyPlayers(event.roster).values()],w=effective(e,selected);
    const ranked=await predictionsFor(db,event,[...e,...w],predictDeck);
    const byId=new Map(ranked.map(player=>[player.id,{...player,deckName:player.prediction.finalDeckName}]));
    const snapshot={registered:e.map(p=>byId.get(p.id)),
      selected:selected.map(p=>({...p,deckName:byId.get(p.id).deckName})),effective:w.map(p=>byId.get(p.id)),
      filters:event.filters||extractFilters({},event.date),eventDate:event.date};
    const {rows:[row]}=await db.query(`INSERT INTO walk_in_confirmations(event_year,shop_id,event_id,seq,confirmed_by,roster_at,snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,confirmed_at`,[...key,req.auth.id,event.roster_at,JSON.stringify(snapshot)]);
    await db.query(`UPDATE walk_in_predictions SET version=version+1 WHERE ${matchKey}`,key);
    await req.auditMutation(db,{id:row.id});
    return {confirmation:row};
  })));
  app.post('/api/walk-in/verify-result',handle(req=>transaction(pool,async db=>{
    if(!req.can('results',true))throw problem(403,'大会結果の編集権限が必要です。');
    const key=eventKey(req.body);
    if(req.body.confirmed!==true||typeof req.body.resultRevision!=='string'||!/^\d{1,15}(?:\.\d{1,6})?$/.test(req.body.resultRevision))throw problem(400,'全員分の結果を確認してください。');
    await lock(db,key.slice(1));
    await loadEvent(db,key);
    const {rowCount}=await db.query(`UPDATE walk_in_official_results SET status='complete',verified_at=clock_timestamp(),verified_by=$6
      WHERE ${matchKey} AND extract(epoch FROM observed_at)::text=$5 AND status='incomplete' AND jsonb_array_length(roster)>0
        AND EXISTS(SELECT 1 FROM event_results r JOIN events e ON e.id=r.event_record_id
          WHERE extract(year FROM e.event_date)=$1 AND e.shop_id=$2 AND e.event_id=$3 AND e.seq=$4)`,
      [...key,req.body.resultRevision,req.auth.id]);
    if(!rowCount)throw problem(409,'結果が更新されました。取得内容を再確認してください。');
    await req.auditMutation(db);
    return {};
  })));
}
module.exports={triple,eventKey,lock,beginRoster,finishRoster,rosterIsUsable,recordResult,markResultSeen,failResultLookup,installWalkInRoutes};
