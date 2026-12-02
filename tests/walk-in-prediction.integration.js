const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {once}=require('node:events');
const {installLegacySchema}=require('./helpers/legacy-schema');
const {transaction,createSession}=require('../auth-store');

test('walk-in workflow and authorization on isolated PostgreSQL and Chromium',
  {skip:process.env.WALK_TEST_LOCAL!=='1'},async()=>{
  assert.match(process.env.PGHOST||'',/^\/tmp\/dmp-walk-test\.[a-zA-Z0-9]+$/);
  assert.equal(process.env.PGDATABASE,'walk_fixture');
  assert.equal(process.env.DATABASE_URL,undefined);
  const {app,pool}=require('../server');
  const realFetch=globalThis.fetch;
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const key={year:2025,shopId:'10',eventId:'30',seq:'1'};
  const query=key=>'?'+new URLSearchParams(key);
  const participants=[{会員ID:'0009',ハンドルネーム:'Register'}];
  let failRoster=false,failResults=false;
  let resultRows=[['9','Register'],['2','Repeat'],['4','Outside']];
  globalThis.fetch=async (raw,options)=>{
    const url=new URL(String(raw));
    assert.equal(url.hostname,'www.dmp-ranking.com');
    if(url.pathname==='/event.asp')return new Response('<h1>Walk fixture</h1><p>2025/12/21</p>');
    if(url.pathname.includes('EventParticipantsList'))return failRoster?new Response('',{status:502}):Response.json({d:participants});
    if(url.pathname.includes('EventResult.aspx'))return failResults?new Response('',{status:502}):Response.json({d:JSON.parse(options.body).offset?[]:
      resultRows.map(([id,name],index)=>({会員ID:id,ハンドルネーム:name,順位:String(index+1)}))});
    throw Error('Unexpected provider request');
  };
  let browser;
  try{
    await installLegacySchema({exec:sql=>pool.query(sql)});
    await pool.query(fs.readFileSync('migrations/017_auth.sql','utf8'));
    await pool.query(`INSERT INTO players(dmp_id,handle_name) VALUES ('002','Older'),('2','Repeat'),('3','Unknown'),('4','Outside'),('9','Register'),('777','Bye'),('0','Zero'),('6','Friday');
      INSERT INTO events(shop_id,event_id,seq,event_date,event_name) VALUES
      ('10','90','1','2025-11-23','Boundary'),('10','91','1','2025-11-30','Same day A'),('10','92','1','2025-11-30','Same day B'),
      ('20','92','1','2025-12-14','Different shop'),('10','93','1','2025-12-12','Friday'),('10','94','1','2025-12-21','Same day future');
      INSERT INTO event_results(event_record_id,player_id)
      SELECT e.id,p.id FROM (VALUES ('90','002'),('90','2'),('91','2'),('92','2'),('92','3'),('92','777'),('92','0'),
        ('92','9'),('93','6'),('94','6')) v(event,id) JOIN events e ON e.event_id=v.event AND e.shop_id='10' JOIN players p ON p.dmp_id=v.id;
      INSERT INTO event_results(event_record_id,player_id) SELECT e.id,p.id FROM events e CROSS JOIN players p WHERE e.shop_id='20' AND p.dmp_id='4';
      INSERT INTO decks(name) VALUES ('Known');
      INSERT INTO deck_history(player_id,shop_id,event_id,seq,event_date,deck_name)
      SELECT id,'10','92','1','2025-11-30','Known' FROM players WHERE dmp_id='2'`);
    const legacySnapshot=async()=>Promise.all(['events','event_results','deck_history','players','decks'].map(async table=>
      (await pool.query(`SELECT count(*) AS count,md5(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text) AS fingerprint FROM ${table} t`)).rows[0]));
    const before=await legacySnapshot();
    const migration=fs.readFileSync('migrations/018_walk_in_predictions.sql','utf8');
    await pool.query(migration);await pool.query(migration);
    assert.deepEqual(await legacySnapshot(),before);
    async function account(id,role,permissions){
      return transaction(pool,async db=>{
        const {rows:[row]}=await db.query("INSERT INTO auth_accounts(dmp_id,handle_name,role,password_hash,must_change) VALUES($1,$1,$2,'fixture',false) RETURNING id",[id,role]);
        for(const [feature,canEdit] of Object.entries(permissions))await db.query('INSERT INTO auth_permissions VALUES($1,$2,$3)',[row.id,feature,canEdit]);
        const session=await createSession(db,row.id);
        return {id:row.id,value:session.token,cookie:'dmp_session='+session.token};
      });
    }
    const admin=await account('100','admin',{});
    const view=await account('200','user',{walkIn:false});
    const none=await account('300','user',{participants:false});
    const edit=await account('400','user',{walkIn:true});
    const reviewer=await account('500','user',{walkIn:false,results:true});
    const resultViewer=await account('600','user',{results:false});
    const predictionViewer=await account('610','user',{prediction:false});
    const legacyCheckin=await account('620','user',{checkin:false});
    const request=(pathname,user,method='GET',body)=>realFetch(origin+pathname,{method,headers:{
      'X-DMP-Request':'1',...(user?{Cookie:user.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})
    },...(body?{body:JSON.stringify(body)}:{})});
    async function json(path,user,method,body){
      const r=await request(path,user,method,body),data=await r.json();
      assert.equal(r.status,200,JSON.stringify(data));
      return data;
    }
    const state=(user=admin,k=key)=>json('/api/walk-in'+query(k),user);
    const load=(user=admin,k=key)=>json('/api/participants',user,'POST',k);
    const save=(user,version,selectedIds,k=key)=>request('/api/walk-in',user,'PUT',{...k,version,selectedIds,filters:{scope:'all',period:'4'}});
    const confirm=(s)=>json('/api/walk-in/confirm',admin,'POST',{...key,version:s.version,rosterRevision:s.rosterRevision});
    for (const [method,path] of [['GET','/api/walk-in'],['GET','/api/walk-in/candidates'],['GET','/api/walk-in/event'],['PUT','/api/walk-in'],['POST','/api/walk-in/confirm'],['POST','/api/walk-in/verify-result']]) {
      assert.equal((await request(path+query(key),null,method)).status,401);
      assert.equal((await request(path+query(key),none,method)).status,403);
    }
    assert.equal((await request('/api/participants',view,'POST',key)).status,403);
    const publicData=await load(none);
    assert.ok(!Object.keys(publicData).some(key=>/walk/i.test(key)));
    await load();
    assert.equal((await json('/api/walk-in/event'+query(key),view)).year,2025);
    assert.equal((await save(view,0,['2'])).status,403);
    const candidateData=await json('/api/walk-in/candidates'+query(key),admin);
    assert.deepEqual(candidateData.candidates.map(p=>[p.id,p.eventCount,p.weekCount,p.lastDate,p.latestDeck]),[
      ['2',3,2,'2025-11-30','Known'],['4',1,1,'2025-12-14',null],['3',1,1,'2025-11-30',null]]);
    const local=await json('/api/walk-in/candidates'+query({...key,scope:'shop',search:'0002'}),view);
    assert.deepEqual(local.candidates.map(p=>p.id),['2']);
    const races=await Promise.all([save(edit,0,['002','3']),save(edit,0,['002','3'])]);
    assert.deepEqual(races.map(r=>r.status).sort(),[200,409]);
    let saved=await state();
    assert.deepEqual(saved.walk.map(p=>p.prediction.finalDeckName),['Known',null]);
    const ordinaryPrediction=await json('/api/participants?purpose=prediction',predictionViewer,'POST',key);
    assert.deepEqual(ordinaryPrediction.participants.map(p=>p.id),['0009']);
    assert.ok(!Object.keys(ordinaryPrediction).some(field=>/walk/i.test(field)));
    assert.equal((await request('/api/walk-in/confirm',view,'POST',{...key,version:saved.version,rosterRevision:saved.rosterRevision})).status,403);
    assert.equal(Object.hasOwn(await state(view),'registered'),false);
    participants.push({会員ID:'0002',ハンドルネーム:'Repeat'});
    await load();
    assert.deepEqual((await state()).walk.map(p=>p.id),['3']);
    assert.deepEqual((await state()).selected.map(p=>p.id),['2','3']);
    participants.pop();
    await load();
    saved=await state();
    assert.deepEqual(saved.walk.map(p=>p.id),['2','3']);
    failRoster=true;
    assert.equal((await request('/api/participants',admin,'POST',key)).status,500);
    assert.equal((await state()).rosterAt,saved.rosterAt);
    assert.equal((await state()).canConfirm,false);
    assert.equal((await request('/api/walk-in/confirm',admin,'POST',{...key,version:saved.version,rosterRevision:saved.rosterRevision})).status,409);
    failRoster=false;
    await load();
    await confirm(await state());
    await confirm(await state()); // Historical calendar dates do not block initial or repeated confirmation.
    const frozen=(await state()).confirmation;
    assert.deepEqual(frozen.effective.map(p=>p.deckName),['Known',null]);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM walk_in_confirmations')).rows[0].n,2);
    assert.equal((await save(edit,(await state()).version,[])).status,200);
    assert.deepEqual((await state()).selected,[]);
    assert.deepEqual((await state()).confirmation,frozen);

    const resultUrl='https://www.dmp-ranking.com/event.asp?ShopID=10&EventID=30&Seq=1';
    const result=()=>request('/api/event-result-from-detail',admin,'POST',{detailUrl:resultUrl});
    assert.equal((await result()).status,200);
    const provisional=await state();
    assert.equal(provisional.verification.status,'provisional');
    assert.equal(provisional.verification.hitRate,50);
    assert.deepEqual(provisional.verification.absent,[]);
    assert.equal((await request('/api/walk-in/confirm',admin,'POST',{...key,version:provisional.version,rosterRevision:provisional.rosterRevision})).status,409);
    const review=()=>({ ...key,confirmed:true,resultRevision:provisional.resultCheck.revision });
    assert.equal((await request('/api/walk-in/verify-result',edit,'POST',review())).status,403);
    await json('/api/walk-in/verify-result',reviewer,'POST',review());
    const verified=await state();
    assert.equal(verified.verification.status,'complete');
    assert.deepEqual(verified.verification.absent.map(p=>p.id),['3']);
    assert.equal(verified.verification.coverage,50);
    resultRows=[['9','Register'],['3','Unknown']];
    assert.equal((await result()).status,200);
    assert.equal((await state()).verification.status,'provisional');
    assert.equal((await request('/api/walk-in/verify-result',reviewer,'POST',review())).status,409);
    assert.deepEqual((await state()).confirmation,frozen);
    failResults=true;
    assert.equal((await result()).status,500);
    assert.equal((await state()).verification.status,'incomplete');
    await pool.query("DELETE FROM auth_permissions WHERE account_id=$1 AND feature='walkIn'",[edit.id]);
    assert.equal((await request('/api/walk-in'+query(key),edit)).status,403);
    const logged=await pool.query("SELECT operation,count(*)::int AS count FROM auth_audit WHERE success AND operation LIKE 'walkIn.%' GROUP BY operation ORDER BY operation");
    assert.deepEqual(logged.rows,[{operation:'walkIn.confirm',count:2},{operation:'walkIn.save',count:2},{operation:'walkIn.verify',count:1}]);

    const {beginRoster,finishRoster}=require('../walk-in-store');
    const otherKey={...key,seq:'19'};
    await load(admin,otherKey);
    const unseen=await state(admin,otherKey);
    assert.equal(unseen.canConfirm,true);
    assert.equal((await request('/api/event-result',resultViewer,'POST',{...otherKey,held:'19'})).status,500);
    assert.equal((await state(admin,otherKey)).canConfirm,true);
    failResults=false;
    assert.equal((await request('/api/event-result',resultViewer,'POST',{year:2025,shopId:10,eventId:30,held:19})).status,200);
    assert.equal((await state(admin,otherKey)).canConfirm,false);
    const reused=['10','30','1'];
    const stale=await beginRoster(pool,reused);
    await finishRoster(pool,reused,await beginRoster(pool,reused),{eventDate:'2026-12-20',format:null,participants:[]});
    await finishRoster(pool,reused,stale,{eventDate:'2026-12-20',format:null,participants:[{id:'2',name:'Stale'}]});
    assert.deepEqual((await state(admin,{...key,year:2026})).selected,[]);
    assert.deepEqual((await state(admin,{...key,year:2026})).registered,[]);
    assert.deepEqual((await state()).confirmation,frozen);
    assert.equal((await json('/api/walk-in/event'+query(key),view)).year,null);
    if(process.env.WALK_TEST_BROWSER==='1'){
      await pool.query(`WITH added AS (
          INSERT INTO players(dmp_id,handle_name) SELECT n::text,'Candidate '||n FROM generate_series(1001,1100) n RETURNING id
        ) INSERT INTO event_results(event_record_id,player_id)
          SELECT e.id,added.id FROM events e CROSS JOIN added WHERE e.shop_id='10' AND e.event_id='91'`);
      const {chromium}=require('playwright');
      browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
      for(const [width,seq] of [[390,'10'],[1280,'11']]){
        const context=await browser.newContext({viewport:{width,height:850}});
        await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        await context.addCookies([{url:origin,name:'dmp_session',value:admin.value,httpOnly:true}]);
        const page=await context.newPage(),errors=[];
        let discardPrompts=0;
        page.on('pageerror',error=>errors.push(error.message));
        page.on('dialog',dialog=>{
          if(dialog.message().includes('破棄')){discardPrompts++;return dialog.dismiss();}
          return dialog.accept();
        });
        await page.goto(origin);
        await page.locator('#walk-in-panel').waitFor();
        assert.equal(await page.locator('#get-checkins').isVisible(),false);
        assert.equal(await page.locator('#checkin-confirmed-only').isVisible(),false);
        await page.locator('#event-url').fill('https://www.dmp-ranking.com/event.asp?ShopID=10&EventID=30&Seq='+seq);
        await page.locator('#get-event').click();
        await page.locator('#walk-in-candidates input[value="2"]').check();
        await page.locator('#event-url').fill(resultUrl);
        assert.equal(await page.locator('#walk-in-save').isDisabled(),true);
        await page.locator('#get-event').click();
        await page.waitForFunction(()=>document.querySelector('#walk-in-selected-count').textContent.includes('1人'));
        assert.equal(discardPrompts,1);
        await page.locator('#event-url').fill(resultUrl.replace(/1$/,seq));
        assert.match(await page.locator('#walk-in-candidate-status').textContent(),/候補 103人/);
        const candidateRegion=page.getByRole('region',{name:'候補者一覧'});
        assert.ok(await candidateRegion.evaluate(node=>node.scrollWidth<=node.clientWidth));
        await page.locator('#walk-in-next').click();
        await page.getByText('51〜100人を表示',{exact:false}).waitFor();
        assert.match(await page.locator('#walk-in-selected-count').textContent(),/1人/);
        await page.locator('#walk-in-mode button[value="walk"]').click();
        await page.locator('#prediction-view-pie').click();
        await page.locator('#prediction-summary-pie').getByText('表示できる母数データがありません',{exact:true}).waitFor();
        await page.locator('#walk-in-filters input[name="search"]').fill('Outside');
        await page.getByRole('button',{name:'候補を表示'}).click();
        await page.locator('#walk-in-candidates input[value="4"]').waitFor();
        assert.match(await page.locator('#walk-in-selected').textContent(),/Repeat/);
        await page.getByRole('button',{name:'選択を保存'}).click();
        await page.waitForFunction(()=>document.getElementById('walk-in-confirm').disabled===false);
        for(const [option,count] of [['registered',1],['combined',2],['walk',1]]){
          await page.locator('#walk-in-mode button[value="'+option+'"]').click();
          assert.equal(await page.locator('#walk-in-mode button[value="'+option+'"]').getAttribute('aria-pressed'),'true');
          await page.waitForFunction(count=>document.querySelectorAll('#participant-list tr').length===count,count);
          assert.match(await page.locator('#prediction-summary-status').textContent(),new RegExp('予想対象者'+count+'人'));
          assert.match(await page.locator('#participant-count').textContent(),new RegExp('表示・集計 '+count+'人'));
          assert.equal(await page.locator('#prediction-summary-pie svg[role="img"]').count(),1);
        }
        await page.getByRole('button',{name:'予想を確定する',exact:true}).click();
        await page.getByText('確定内容',{exact:true}).waitFor();
        assert.equal((await request('/api/event-result-from-detail',admin,'POST',{detailUrl:resultUrl.replace(/1$/,seq)})).status,200);
        await page.evaluate(()=>window.walkInPrediction.reload());
        await page.getByText('暫定値。全員分の結果が揃ったか未確認です。',{exact:true}).waitFor();
        await page.locator('#walk-in-verify-result').click();
        await page.getByText('照合済み。',{exact:true}).waitFor();
        await page.reload();
        await page.locator('#event-url').fill(resultUrl.replace(/1$/,seq));
        await page.getByRole('button',{name:'保存済み予想を表示'}).click();
        await page.getByText('照合済み。',{exact:true}).waitFor();
        assert.match(await page.locator('#walk-in-event').textContent(),/2025-12-21/);
        assert.equal(await page.locator('#walk-in-manual-year').isVisible(),false);
        await page.locator('#event-url').fill(resultUrl);
        await page.getByRole('button',{name:'保存済み予想を表示'}).click();
        await page.locator('#walk-in-manual-year').waitFor();
        await page.locator('#walk-in-open input[name=year]').fill('2025');
        await page.getByRole('button',{name:'保存済み予想を表示'}).click();
        await page.waitForFunction(()=>document.getElementById('walk-in-event-key').textContent.endsWith('開催回 1'));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.deepEqual(errors,[]);
        await context.close();
      }
      const neutral=await browser.newContext();
      await neutral.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await neutral.addCookies([{url:origin,name:'dmp_session',value:predictionViewer.value,httpOnly:true}]);
      const predictionPage=await neutral.newPage();
      await predictionPage.goto(origin);
      await predictionPage.waitForFunction(()=>document.body.classList.contains('auth-live'));
      assert.equal(await predictionPage.locator('#walk-in-panel').isVisible(),false);
      await predictionPage.locator('#event-url').fill(resultUrl);
      await predictionPage.locator('#get-event').click();
      await predictionPage.waitForFunction(()=>document.querySelector('#prediction-summary-status').textContent.includes('予想対象者1人'));
      await neutral.addCookies([{url:origin,name:'dmp_session',value:admin.value,httpOnly:true}]);
      await predictionPage.goto(origin+'/admin');
      const accountEditor=predictionPage.locator('.auth-record').filter({has:predictionPage.getByRole('heading',{name:'620 / 620',exact:true})});
      await accountEditor.getByText('権限設定',{exact:true}).click();
      assert.equal(await accountEditor.getByText('チェックイン連携',{exact:true}).count(),0);
      await accountEditor.getByRole('button',{name:'全権限解除'}).click();
      const savedPermissions=predictionPage.waitForResponse(response=>response.url().endsWith('/'+legacyCheckin.id+'/permissions'));
      await accountEditor.getByRole('button',{name:'権限を保存'}).click();
      assert.equal((await savedPermissions).status(),200);
      const checkinPermissions=await pool.query('SELECT feature,can_edit FROM auth_permissions WHERE account_id=$1',[legacyCheckin.id]);
      assert.deepEqual(checkinPermissions.rows,[{feature:'checkin',can_edit:false}]);
      await neutral.close();
    }
  }finally{
    if(browser)await browser.close();
    globalThis.fetch=realFetch;
    await new Promise(resolve=>server.close(resolve));await pool.end();
  }
});
