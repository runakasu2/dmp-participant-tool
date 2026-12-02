const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {once} = require('node:events');
const {installLegacySchema} = require('./helpers/legacy-schema');
const {hashPassword,temporaryPassword,digest} = require('../auth-store');
const {routes,features} = require('../auth-policy');

const enabled = process.env.AUTH_TEST_LOCAL_PG === '1';
test('authentication and authorization through the real server and isolated PostgreSQL', {skip:!enabled}, async () => {
  // Only a dedicated scratch DB via a Unix socket is allowed.
  assert.match(process.env.PGHOST || '', /^\/tmp\/dmp-auth-pg\.[a-zA-Z0-9]+$/);
  assert.equal(process.env.PGDATABASE,'dmp_auth_test');
  assert.equal(process.env.DATABASE_URL,undefined);
  assert.equal(process.env.RENDER,undefined);
  const {app,pool} = require('../server');
  const server = app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const origin = 'http://127.0.0.1:'+server.address().port;
    const migration=readFileSync('migrations/017_auth.sql','utf8');
    await installLegacySchema({exec:sql=>pool.query(sql)});
    await pool.query("INSERT INTO players(dmp_id,handle_name) VALUES ('100','選手DBの名前')");
    await pool.query(migration);
    await pool.query(migration);
    await pool.query(readFileSync('migrations/018_walk_in_predictions.sql','utf8'));
    assert.equal((await pool.query("SELECT handle_name FROM players WHERE dmp_id='100'")).rows[0].handle_name,'選手DBの名前');
    const initial=temporaryPassword();
    const {rows:[admin]}=await pool.query("INSERT INTO auth_accounts(dmp_id,handle_name,role,password_hash) VALUES ('100','管理者','admin',$1) RETURNING id",[await hashPassword(initial)]);
    const request = (path,{method='GET',body,cookie,csrf=true,headers:extra}={}) => {
      const headers={...extra};
      if (csrf) headers['X-DMP-Request']='1';
      if (cookie) headers.Cookie=cookie;
      if (body!==undefined) headers['Content-Type']='application/json';
      return fetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    };
    const post=(path,body,cookie,extra)=>request(path,{method:'POST',body,cookie,...extra});
    const login=(dmpId,password,cookie)=>post('/api/auth/login',{dmpId,password},cookie);
    const cookieOf=response=>response.headers.get('set-cookie')?.split(';')[0];
    const change=(current,password,cookie)=>post('/api/auth/password',{current,password},cookie);

    assert.equal((await request('/')).headers.get('location'),'/login');
    assert.equal((await request('/login')).status,200);
    assert.equal((await request('/healthz')).status,200);
    for (const route of routes) {
      assert.equal((await request(route.path.replace(':id','1'),{method:route.method})).status,401,route.path);
    }
    for(const file of ['/AUTH_SPEC.md','/project_full_source.txt','/.env','/server.js','/auth.js','/checkin-participants.js','/migrations/017_auth.sql','/index.html.bak','/auth-shell.html']) {
      assert.equal((await request(file)).status,404,file);
    }
    const installed=app.router.stack.flatMap(layer=>layer.route ? Object.keys(layer.route.methods)
      .map(method=>method.toUpperCase()+' '+layer.route.path) : []);
    const protectedRoutes=installed.filter(key=>key.includes(' /api/')&&!key.includes(' /api/auth/')&&!key.includes(' /api/admin/'));
    assert.deepEqual(protectedRoutes.sort(),routes.map(route=>route.method+' '+route.path).sort());

    const wrong=await login('100','bad');
    const absent=await login('999','bad');
    assert.equal(wrong.status,401);
    assert.deepEqual(await wrong.json(),await absent.json());
    assert.equal((await post('/api/auth/login',{dmpId:'100',password:initial},null,{csrf:false})).status,403);
    assert.equal((await post('/api/auth/login',{dmpId:'100',password:initial},null,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);

    const first=await login('100',initial);
    assert.equal(first.status,200);
    const firstCookie=cookieOf(first);
    assert.match(first.headers.get('set-cookie'),/HttpOnly; SameSite=Lax/);
    assert.equal(first.headers.get('cache-control'),'no-store');
    assert.equal((await request('/',{cookie:firstCookie})).headers.get('location'),'/account');
    assert.equal((await request('/script.js',{cookie:firstCookie})).status,403);
    assert.equal((await request('/api/events',{cookie:firstCookie})).status,403);
    assert.equal((await request('/api/admin/accounts',{cookie:firstCookie})).status,403);
    const firstSession=(await pool.query('SELECT token_hash,expires_at FROM auth_sessions')).rows[0];
    assert.equal(firstSession.token_hash,digest(firstCookie.split('=')[1]));
    assert.ok(Math.abs((firstSession.expires_at-Date.now())/86400000-90)<0.01);

    const ownerPassword=temporaryPassword();
    const second=await login('100',initial,firstCookie);
    const secondCookie=cookieOf(second);
    assert.notEqual(secondCookie,firstCookie);
    assert.equal((await request('/api/auth/me',{cookie:firstCookie})).status,401);
    const otherCookie=cookieOf(await login('100',initial));
    assert.equal((await change('wrong',ownerPassword,secondCookie)).status,400);
    const rotated=await change(initial,ownerPassword,secondCookie);
    assert.equal(rotated.status,200);
    const owner=cookieOf(rotated);
    const express=require('express');
    const {Pool}=require('pg');
    const {installAuth}=require('../auth');
    const resumed=express(), resumedPool=new Pool();
    const runtime=process.env.NODE_ENV;
    process.env.NODE_ENV='production';
    try {installAuth(resumed,resumedPool,express);}
    finally {if(runtime===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=runtime;}
    const resumedServer=resumed.listen(0,'127.0.0.1');
    try {
      await once(resumedServer,'listening');
      const endpoint='http://127.0.0.1:'+resumedServer.address().port+'/api/auth/';
      const restored=await fetch(endpoint+'me',{headers:{Cookie:'__Host-'+owner}});
      assert.equal(restored.status,200);
      assert.equal((await restored.json()).account.id,admin.id);
      const productionLogin=await fetch(endpoint+'login',{method:'POST',
        headers:{'Content-Type':'application/json','X-DMP-Request':'1'},body:JSON.stringify({dmpId:'100',password:ownerPassword})});
      assert.equal(productionLogin.status,200);
      assert.match(productionLogin.headers.get('set-cookie'),/^__Host-dmp_session=.*; HttpOnly; Secure; SameSite=Lax$/);
    } finally {
      if(resumedServer.listening)await new Promise(resolve=>resumedServer.close(resolve));
      await resumedPool.end();
    }
    assert.notEqual(owner,secondCookie);
    for(const old of [secondCookie,otherCookie]) assert.equal((await request('/api/auth/me',{cookie:old})).status,401);
    assert.equal((await request('/?unused=1',{cookie:owner})).status,200);
    assert.equal((await request('/AUTH_SPEC.md',{cookie:owner})).status,404);

    assert.equal((await post('/api/admin/accounts/'+admin.id+'/status',{active:false},owner)).status,409);
    assert.equal((await post('/api/admin/accounts/'+admin.id+'/permissions',{role:'user',permissions:{}},owner)).status,409);
    const issue=(dmpId,role='user',permissions={})=>post('/api/admin/accounts',{dmpId,role,permissions,handleName:'テスト利用者'},owner);
    const created=await issue('200');
    assert.equal(created.status,201);
    const {account:user,password:temp}=await created.json();
    assert.equal(user.handle_name,'テスト利用者');
    assert.equal(Object.hasOwn(user,'password_hash'),false);
    assert.equal((await issue('200')).status,409);
    assert.equal((await issue('201','user',{events:'edit'})).status,400);
    const userPassword=temporaryPassword().slice(0,8);
    const temporaryCookie=cookieOf(await login('200',temp));
    assert.equal((await change(temp,userPassword.slice(0,7),temporaryCookie)).status,400);
    const changed=await change(temp,userPassword,temporaryCookie);
    assert.equal(changed.status,200);
    let userCookie=cookieOf(changed);
    const me=async()=> (await request('/api/auth/me',{cookie:userCookie})).json();
    assert.deepEqual((await me()).account.permissions,{});
    assert.equal((await request('/admin',{cookie:userCookie})).status,403);
    assert.equal((await request('/api/admin/accounts',{cookie:userCookie})).status,403);
    for(const route of routes) assert.equal((await request(route.path.replace(':id','1'),{
      method:route.method,cookie:userCookie})).status,403,route.path);
    const grants=permissions=>post('/api/admin/accounts/'+user.id+'/permissions',{role:'user',permissions},owner);
    if (process.env.AUTH_TEST_BROWSER==='1') {
      await require('./helpers/auth-browser').verifyAuthUI({origin,owner,grants,userPassword});
    }
    assert.equal((await grants({events:'view',decks:'view'})).status,200);
    await pool.query("INSERT INTO events(shop_id,event_id,seq,event_name) VALUES ('s','e','1','fixture')");
    await pool.query("INSERT INTO decks(name) VALUES ('登録済み')");
    const catalogue=await request('/api/events?includeResults=1',{cookie:userCookie});
    assert.equal(catalogue.status,200);
    assert.equal(Object.hasOwn((await catalogue.json()).events[0],'best_four'),false);
    assert.equal((await request('/api/best-four',{cookie:userCookie})).status,403);
    assert.equal((await request('/api/event-results?shopId=s&eventId=e&seq=1',{cookie:userCookie})).status,403);
    assert.equal((await post('/api/decks',{name:'denied'},userCookie)).status,403);
    assert.equal((await request('/api/players',{cookie:userCookie,method:'GET'})).status,403);
    assert.equal((await grants({decks:'edit'})).status,200);
    assert.equal((await request('/api/events',{cookie:userCookie})).status,403);
    const added=await post('/api/decks',{name:'追加',formats:['original']},userCookie);
    assert.equal(added.status,200,await added.text());
    assert.equal((await post('/api/decks',{name:'csrf'},userCookie,{csrf:false})).status,403);
    assert.equal((await grants(Object.fromEntries(Object.entries(features).map(([key,value])=>[key,value[1]?'edit':'view'])))).status,200);
    for(const path of ['/api/decks/1/merge','/api/events/reset','/api/deck-memo/archives/1/reset','/api/matching-archives/1/delete']) {
      assert.equal((await post(path,{},userCookie)).status,403,path);
    }
    assert.equal((await request('/api/deck-memo',{method:'PUT',body:{deckId:null},cookie:userCookie})).status,403);
    assert.equal((await request('/api/event-deck-prediction',{method:'PUT',body:{mode:'auto'},cookie:userCookie})).status,403);
    assert.equal((await post('/api/deck-memo/table-drafts',{action:'cancel'},userCookie)).status,403);
    assert.equal((await request('/api/setup-db',{cookie:owner})).status,403);
    assert.equal((await request('/api/db-test',{cookie:owner})).status,403);
    assert.equal((await request('/api/not-registered',{cookie:userCookie})).status,403);
    assert.equal((await request('/api/DECKS',{cookie:userCookie})).status,403);
    assert.equal((await request('/api/decks/',{cookie:userCookie})).status,403);

    const history={dmpId:'100',shopId:'s',eventId:'e',seq:'1',deckId:1,eventDate:'2026-11-29'};
    const historyCount=async()=> (await pool.query('SELECT count(*)::int AS count FROM deck_history')).rows[0].count;
    const before=await historyCount();
    await pool.query(`CREATE FUNCTION reject_test_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.operation='history.save' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_test_audit BEFORE INSERT ON auth_audit FOR EACH ROW EXECUTE FUNCTION reject_test_audit();`);
    try {
      assert.equal((await post('/api/deck-history',history,owner)).status,503);
      assert.equal(await historyCount(),before);
    } finally {await pool.query('DROP TRIGGER reject_test_audit ON auth_audit; DROP FUNCTION reject_test_audit();');}
    assert.equal((await post('/api/deck-history',history,owner)).status,200);
    assert.equal(await historyCount(),before+1);
    const audited=await (await request('/api/admin/audit?operation=history.save&actor=100',{cookie:owner})).json();
    assert.equal(audited.entries.filter(entry=>entry.success).length,1);
    assert.equal(audited.entries[0].target_dmp_id,'100');

    const otherSession=cookieOf(await login('200',userPassword));
    const status=active=>post('/api/admin/accounts/'+user.id+'/status',{active},owner);
    assert.equal((await status(false)).status,200);
    assert.equal((await request('/api/auth/me',{cookie:userCookie})).status,401);
    assert.equal((await login('200',userPassword)).status,401);
    assert.equal((await request('/api/auth/me',{cookie:otherSession})).status,401);
    const priorPermissions=(await pool.query('SELECT feature,can_edit FROM auth_permissions WHERE account_id=$1 ORDER BY feature',[user.id])).rows;
    assert.equal((await status(true)).status,200);
    userCookie=cookieOf(await login('200',userPassword));
    assert.deepEqual((await pool.query('SELECT feature,can_edit FROM auth_permissions WHERE account_id=$1 ORDER BY feature',[user.id])).rows,priorPermissions);
    const another=cookieOf(await login('200',userPassword));
    const {password:reset}=await (await post('/api/admin/accounts/'+user.id+'/reset',{},owner)).json();
    assert.equal((await request('/api/auth/me',{cookie:userCookie})).status,401);
    assert.equal((await login('200',userPassword)).status,401);
    assert.equal((await request('/api/auth/me',{cookie:another})).status,401);
    userCookie=cookieOf(await login('200',reset));
    assert.equal((await request('/api/decks',{cookie:userCookie})).status,403);
    const oldHash=digest(userCookie.split('=')[1]);
    await pool.query("UPDATE auth_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[oldHash]);
    assert.equal((await request('/api/auth/me',{cookie:userCookie})).status,401);
    userCookie=cookieOf(await login('200',reset));
    assert.equal((await post('/api/auth/logout',{},userCookie)).status,200);
    assert.equal((await request('/api/auth/me',{cookie:userCookie})).status,401);

    const colleagueData=await (await issue('300','admin')).json();
    const colleagueCookie=cookieOf(await change(colleagueData.password,temporaryPassword(),cookieOf(await login('300',colleagueData.password))));
    const changes=await Promise.all([
      post('/api/admin/accounts/'+admin.id+'/status',{active:false},owner),
      post('/api/admin/accounts/'+colleagueData.account.id+'/permissions',{role:'user',permissions:{}},colleagueCookie)
    ]);
    assert.deepEqual(changes.map(response=>response.status).sort(),[200,409]);
    assert.equal(Number((await pool.query("SELECT count(*) FROM auth_accounts WHERE active AND role='admin'")).rows[0].count),1);
    const activeAdmin=changes[0].ok?colleagueCookie:owner;
    const logs=await request('/api/admin/audit?actor=200&operation=login',{cookie:activeAdmin});
    assert.equal(logs.status,200);
    assert.ok((await logs.json()).entries.length>=4);
    const byName=await (await request('/api/admin/audit?actor='+encodeURIComponent('テスト利用者')+'&operation=account.resume',{cookie:activeAdmin})).json();
    assert.equal(byName.entries[0].target_name,'テスト利用者');
    assert.ok(byName.entries[0].actor_name);
    for(const operation of ['account.permissions','account.suspend','account.resume','account.password-reset','decks.save']) {
      assert.ok((await pool.query('SELECT 1 FROM auth_audit WHERE operation=$1 AND success LIMIT 1',[operation])).rowCount,operation);
    }
    await pool.query(`INSERT INTO auth_audit(actor_id,operation,target,success,details)
      SELECT $1,'account.create','200',true,'{"password":"hidden-fixture"}'::jsonb FROM generate_series(1,52)`,[admin.id]);
    const filtered='/api/admin/audit?actor=200&operation=account.create';
    const auditFirst=await (await request(filtered,{cookie:activeAdmin})).json();
    const auditSecond=await (await request(filtered+'&page=2',{cookie:activeAdmin})).json();
    assert.equal(auditFirst.entries.length,50);
    assert.equal(auditFirst.more,true);
    assert.equal(auditSecond.entries.length,3);
    assert.equal(auditSecond.more,false);
    assert.ok(auditSecond.entries.every(entry=>entry.target_dmp_id==='200'));
    assert.ok(!JSON.stringify(auditFirst).includes('hidden-fixture'));
    await pool.query("DELETE FROM auth_audit WHERE details ? 'password'");
    const auditJson=JSON.stringify((await pool.query('SELECT * FROM auth_audit')).rows);
    for(const sensitive of [initial,temp,reset,userPassword,ownerPassword,owner.split('=')[1]]) {
      assert.equal(auditJson.includes(sensitive),false);
    }
    let limited;
    for(let i=0;i<21&&!limited;i++) limited=(await login('999','bad')).status===429;
    assert.equal(limited,true);
    await pool.query("UPDATE auth_login_limits SET expires_at=now()-interval '1 second'");
    assert.equal((await login('999','bad')).status,401);
  } finally {
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    await pool.end();
  }
});
