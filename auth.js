const path = require('node:path');
const fs = require('node:fs');
const {features, routes, permits, can} = require('./auth-policy');
const {digest, temporaryPassword, validId, validPassword, problem, hashPassword, verifyPassword,
  transaction, audit, createSession, lookup, handleName} = require('./auth-store');

const accountFields = 'id,dmp_id,handle_name,role,active,must_change,created_at,last_login_at';
const publicFiles = new Set(['favicon.png', 'style.css', 'auth-ui.js']);
const privateFiles = new Set([
  'prediction-summary.js', 'checkin-ui-data.js', 'walk-in-ui.js', 'deck-select.js', 'event-reset-ui.js',
  'card-art.js', 'event-cards.js', 'deck-image-ui.js', 'deck-pie.js', 'event-filters.js',
  'deck-trend-ui.js', 'deck-period-ui.js', 'best-four-ui.js', 'provisional-results-ui.js',
  'script.js', 'saved-list-pager.js', 'table-deck-drafts-ui.js', 'deck-memo-ui.js',
  'matching-archive-ui.js', 'deck-memo-import-ui.js', 'rps-ui.js', 'winrate-ui.js', 'workspace-ui.js'
]);
const deny = (res, status, error) => res.status(status).json({success: false, error});
const loginError = 'DMP IDまたはパスワードを確認してください。';
const currentRequired = () => problem(401, 'ログインしてください。');
const publicAccount = account => ({
  id: account.id, dmp_id: account.dmp_id, handle_name: account.handle_name,
  role: account.role, must_change: account.must_change, permissions: account.permissions
});

async function updatePermissions(db, id, permissions) {
  await db.query('DELETE FROM auth_permissions WHERE account_id=$1', [id]);
  if (Object.keys(permissions).length) await db.query(`INSERT INTO auth_permissions(account_id,feature,can_edit)
      SELECT $1,key,value='edit' FROM jsonb_each_text($2::jsonb)`, [id, JSON.stringify(permissions)]);
}

function readPermissions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(400, '権限が不正です。');
  for (const [key, access] of Object.entries(value)) {
    if (!Object.hasOwn(features, key) || (access !== 'view' && !(access === 'edit' && features[key][1]))) {
      throw problem(400, '権限が不正です。');
    }
  }
  return value;
}

function installAuth(app, pool, express) {
  const secure = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const cookieName = secure ? '__Host-dmp_session' : 'dmp_session';
  const cookie = {httpOnly: true, secure, sameSite: 'lax', path: '/'};
  const retention = Number(process.env.AUTH_AUDIT_RETENTION_DAYS ?? 365);
  if (!Number.isInteger(retention) || retention < 1 || retention > 36500) throw Error('Invalid audit retention');
  if (process.env.RENDER === 'true') app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  const workspace = fs.readFileSync(path.join(__dirname,'index.html'),'utf8')
    .replace('<html lang="ja">','<html lang="ja" class="auth-pending">')
    .replace('<!-- account-bootstrap -->','<script src="/auth-ui.js"></script>');
  const send = (res, file) => res.sendFile(path.join(__dirname, file), {cacheControl: false});
  const readToken = req => {
    const match = (req.get('cookie') || '').match(new RegExp('(?:^|; *)' + cookieName + '=([A-Za-z0-9_-]{43})(?=;|$)'));
    return match?.[1];
  };

  app.use((req,res,next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    });
    next();
  });
  app.get('/healthz', (req,res) => res.json({ok: true}));
  app.use((req,res,next) => {
    if (['GET','HEAD'].includes(req.method) && publicFiles.has(req.path.slice(1))) return send(res, req.path.slice(1));
    if (!['GET','HEAD','OPTIONS'].includes(req.method) &&
        (req.get('X-DMP-Request') !== '1' || ['cross-site','same-site'].includes(req.get('Sec-Fetch-Site')))) {
      // Protected API authentication takes precedence over CSRF errors.
      req.authCsrfRejected = true;
    }
    next();
  });

  const json = express.json({limit: '100kb'});
  const limits = async (req,scope) => {
    const ip = digest(scope + ':ip:' + req.ip);
    const global = digest(scope + ':global');
    const {rows} = await pool.query(`INSERT INTO auth_login_limits(key,attempts,expires_at)
      SELECT key,1,now()+interval '5 minutes' FROM unnest($1::text[]) key ORDER BY key
      ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN auth_login_limits.expires_at<=now() THEN 1
        ELSE LEAST(auth_login_limits.attempts+1,10000) END,
      expires_at=CASE WHEN auth_login_limits.expires_at<=now() THEN EXCLUDED.expires_at ELSE auth_login_limits.expires_at END
      RETURNING key,attempts`, [[ip, global]]);
    return rows.some(row => row.attempts > (row.key === ip ? 20 : 300));
  };

  app.post('/api/auth/login', (req,res,next) => req.authCsrfRejected ? deny(res,403,'リクエストを確認できません。') : next(), json, async (req,res) => {
    const {dmpId, password} = req.body || {};
    if (await limits(req,'login')) {
      res.set('Retry-After','300');
      await audit(pool,null,'login',validId(dmpId) ? dmpId : null,false,{limited:true});
      return deny(res,429,loginError);
    }
    const account = validId(dmpId) && (await pool.query(
      'SELECT id,active,password_hash FROM auth_accounts WHERE dmp_id=$1', [dmpId])).rows[0];
    const bounded = typeof password === 'string' && Buffer.byteLength(password) <= 256;
    const verified = await verifyPassword(bounded ? password : '', account?.password_hash);
    const session = await transaction(pool, async db => {
      const current = account && verified && bounded && (await db.query(
        'SELECT active,password_hash FROM auth_accounts WHERE id=$1 FOR UPDATE', [account.id])).rows[0];
      if (!current?.active || current.password_hash !== account.password_hash) {
        await audit(db,null,'login',validId(dmpId) ? dmpId : null,false);
        return null;
      }
      const existing = readToken(req);
      if (existing) await db.query('DELETE FROM auth_sessions WHERE token_hash=$1', [digest(existing)]);
      await db.query('UPDATE auth_accounts SET last_login_at=now() WHERE id=$1',[account.id]);
      await audit(db,account.id,'login',dmpId,true);
      return createSession(db,account.id);
    });
    if (!session) return deny(res,401,loginError);
    res.cookie(cookieName,session.token,{...cookie,expires:session.expires}).json({success:true});
  });

  app.use(async (req,res,next) => {
    const api = req.path === '/api' || req.path.startsWith('/api/');
    const page = ['GET','HEAD'].includes(req.method) && ['/', '/index.html','/login','/account','/admin'].includes(req.path);
    const asset = ['GET','HEAD'].includes(req.method) && privateFiles.has(req.path.slice(1));
    if (!api && !page && !asset) return res.sendStatus(404);
    const token = readToken(req);
    req.auth = await lookup(pool, token);
    req.authToken = token;
    req.can = (feature,edit) => can(req.auth,feature,edit);
    if (page) {
      if (!req.auth) return req.path === '/login' ? send(res,'auth-shell.html') : res.redirect(303,'/login');
      if (req.auth.must_change && req.path !== '/account') return res.redirect(303,'/account');
      if (req.path === '/login') return res.redirect(303,'/');
      if (req.path === '/admin' && req.auth.role !== 'admin') return res.sendStatus(403);
      if (req.path === '/account' || req.path === '/admin') return send(res,'auth-shell.html');
      return res.type('html').send(workspace);
    }
    if (!req.auth) return deny(res,401,'ログインしてください。');
    res.set('X-DMP-Access',accessVersion(req.auth));
    if (req.authCsrfRejected) return deny(res,403,'リクエストを確認できません。');
    if (asset) return req.auth.must_change ? res.sendStatus(403) : send(res,req.path.slice(1));
    next();
  });

  app.get('/api/auth/me', (req,res) => res.json({account:publicAccount(req.auth),features,version:accessVersion(req.auth)}));
  app.post('/api/auth/logout', async (req,res) => {
    await pool.query('DELETE FROM auth_sessions WHERE token_hash=$1',[digest(req.authToken)]);
    res.clearCookie(cookieName,cookie).json({success:true});
  });
  app.post('/api/auth/password', json, async (req,res) => {
    const {current,password} = req.body || {};
    if (!validPassword(password) || typeof current !== 'string' || Buffer.byteLength(current)>256 || current===password) {
      throw problem(400,'現在と異なる8文字以上のパスワードを入力してください（最大256バイト）。');
    }
    if (await limits(req,'password')) throw problem(429,'時間をおいて再試行してください。');
    const {id} = req.auth;
    const old = (await pool.query('SELECT password_hash FROM auth_accounts WHERE id=$1',[id])).rows[0];
    if (!old || !await verifyPassword(current,old.password_hash)) throw problem(400,'現在のパスワードを確認してください。');
    const hash = await hashPassword(password);
    const session = await transaction(pool,async db => {
      const row = (await db.query('SELECT password_hash FROM auth_accounts WHERE id=$1 FOR UPDATE',[id])).rows[0];
      const authorized = await lookup(db,req.authToken);
      if (!authorized || row.password_hash!==old.password_hash) throw currentRequired();
      await db.query('UPDATE auth_accounts SET password_hash=$2,must_change=false WHERE id=$1',[id,hash]);
      await db.query('DELETE FROM auth_sessions WHERE account_id=$1',[id]);
      await audit(db,id,'password.change',authorized.dmp_id,true);
      return createSession(db,id,authorized.expires_at);
    });
    res.cookie(cookieName,session.token,{...cookie,expires:session.expires}).json({success:true});
  });

  app.use('/api/admin', (req,res,next) => {
    if (req.auth.must_change || req.auth.role !== 'admin') return deny(res,403,'管理者権限が必要です。');
    next();
  });

  function adminTransaction(req,work) {
    return transaction(pool,async db => {
      await db.query('SELECT pg_advisory_xact_lock(701946221)');
      const fresh = await lookup(db,req.authToken);
      if (!fresh || fresh.must_change || fresh.role !== 'admin') throw problem(403,'管理者権限が必要です。');
      return work(db,fresh.id);
    });
  }

  function pagination(req) {
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page<1 || page>100000) throw problem(400,'ページが不正です。');
    return [page,(page-1)*50];
  }

  app.get('/api/admin/accounts',async (req,res) => {
    const [page,offset] = pagination(req);
    const q = String(req.query.q ?? '').slice(0,100);
    const {rows} = await pool.query(`SELECT ${accountFields},
      (a.role='admin' AND a.active AND NOT EXISTS (SELECT 1 FROM auth_accounts b WHERE b.role='admin' AND b.active AND b.id<>a.id)) AS last_active_admin,
      COALESCE((SELECT jsonb_object_agg(feature,CASE WHEN can_edit THEN 'edit' ELSE 'view' END)
        FROM auth_permissions WHERE account_id=a.id),'{}'::jsonb) AS permissions
      FROM auth_accounts a WHERE strpos(lower(dmp_id),lower($1))>0 OR strpos(lower(handle_name),lower($1))>0 OR $1=''
      ORDER BY id DESC LIMIT 51 OFFSET $2`,[q,offset]);
    res.json({page,more:rows.length>50,accounts:rows.slice(0,50)});
  });
  app.get('/api/admin/player-name',async (req,res) => {
    if (!validId(req.query.dmpId)) throw problem(400,'DMP IDを確認してください。');
    const {rows} = await pool.query('SELECT handle_name FROM players WHERE dmp_id=$1',[req.query.dmpId]);
    res.json({handleName:rows[0]?.handle_name ?? null});
  });
  app.post('/api/admin/accounts',json,async (req,res) => {
    const {dmpId, handleName:input, role} = req.body || {};
    if (!validId(dmpId) || !['admin','user'].includes(role)) throw problem(400,'DMP IDまたは種別が不正です。');
    const permissions = readPermissions(req.body.permissions ?? {});
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    const account = await adminTransaction(req,async (db,actor) => {
      const name = await handleName(db,dmpId,input);
      const {rows} = await db.query(`INSERT INTO auth_accounts(dmp_id,handle_name,role,password_hash)
        VALUES ($1,$2,$3,$4) ON CONFLICT(dmp_id) DO NOTHING RETURNING ${accountFields}`,[dmpId,name,role,hash]);
      if (!rows.length) throw problem(409,'このDMP IDは登録済みです。');
      await updatePermissions(db,rows[0].id,permissions);
      await audit(db,actor,'account.create',dmpId,true,{role,permissions});
      return rows[0];
    });
    res.status(201).json({account,password});
  });

  function accountRoute(suffix,operation,work) {
    app.post('/api/admin/accounts/:id/'+suffix,json,async (req,res) => {
      if (!/^\d{1,18}$/.test(req.params.id)) throw problem(400,'アカウントを確認してください。');
      const result = await adminTransaction(req,async (db,actor) => {
        const account = (await db.query('SELECT '+accountFields+' FROM auth_accounts WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
        if (!account) throw problem(404,'アカウントが見つかりません。');
        const result = await work(req,db,account);
        await audit(db,actor,result.operation ?? operation,account.dmp_id,true,result.details);
        return result.response;
      });
      res.json({success:true,...result});
    });
  }

  accountRoute('permissions','account.permissions',async (req,db,account) => {
    const {role} = req.body || {};
    const permissions = readPermissions(req.body?.permissions);
    if (!['admin','user'].includes(role)) throw problem(400,'種別が不正です。');
    if (account.active && account.role==='admin' && role==='user') await requireOtherAdmin(db,account.id);
    await db.query('UPDATE auth_accounts SET role=$2 WHERE id=$1',[account.id,role]);
    await updatePermissions(db,account.id,permissions);
    return {details:{role,permissions}};
  });
  accountRoute('status','account.status',async (req,db,account) => {
    const {active} = req.body || {};
    if (typeof active !== 'boolean') throw problem(400,'状態が不正です。');
    if (!active && account.active && account.role==='admin') await requireOtherAdmin(db,account.id);
    await db.query('UPDATE auth_accounts SET active=$2 WHERE id=$1',[account.id,active]);
    if (!active) await db.query('DELETE FROM auth_sessions WHERE account_id=$1',[account.id]);
    return {operation:active?'account.resume':'account.suspend',details:{active}};
  });
  accountRoute('reset','account.password-reset',async (req,db,account) => {
    const password = temporaryPassword();
    await db.query('UPDATE auth_accounts SET password_hash=$2,must_change=true WHERE id=$1',[account.id,await hashPassword(password)]);
    await db.query('DELETE FROM auth_sessions WHERE account_id=$1',[account.id]);
    return {response:{password}};
  });

  app.get('/api/admin/audit',async (req,res) => {
    const [page,offset] = pagination(req);
    const {actor,operation,from,to} = req.query;
    for (const date of [from,to]) {
      if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          date<'0001-01-01' || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)) {
        throw problem(400,'日付が不正です。');
      }
    }
    const {rows} = await pool.query(`SELECT l.id,a.dmp_id AS actor,a.handle_name AS actor_name,
      l.operation,l.target,COALESCE(t.handle_name,p.handle_name) AS target_name,
      COALESCE(t.dmp_id,p.dmp_id,identity.dmp_id) AS target_dmp_id,l.success,l.details,l.created_at
      FROM auth_audit l LEFT JOIN auth_accounts a ON a.id=l.actor_id
      LEFT JOIN LATERAL (SELECT CASE
        WHEN (l.operation='login' OR l.operation LIKE 'account.%' OR l.operation='password.change') AND l.target ~ '^[0-9]{1,50}$' THEN l.target
        WHEN l.details->>'dmpId' ~ '^[0-9]{1,50}$' THEN l.details->>'dmpId' END AS dmp_id) identity ON true
      LEFT JOIN auth_accounts t ON t.dmp_id=identity.dmp_id
      LEFT JOIN players p ON p.dmp_id=identity.dmp_id
      WHERE ($1::text IS NULL OR EXISTS (SELECT 1 FROM unnest(ARRAY[a.dmp_id,a.handle_name,identity.dmp_id,t.handle_name,p.handle_name]) AS names(value)
        WHERE strpos(lower(value),lower($1))>0))
        AND ($2::text IS NULL OR l.operation=$2)
        AND ($3::date IS NULL OR l.created_at >= ($3::timestamp AT TIME ZONE 'Asia/Tokyo'))
        AND ($4::date IS NULL OR l.created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Tokyo'))
      ORDER BY l.created_at DESC,l.id DESC LIMIT 51 OFFSET $5`,
    [String(actor||'').trim().slice(0,100)||null,String(operation||'').slice(0,100)||null,from??null,to??null,offset]);
    res.json({page,more:rows.length>50,entries:rows.slice(0,50).map(row=>({...row,details:visibleAuditDetails(row.details)}))});
  });

  app.use((req,res,next) => {
    const method = req.method==='HEAD' ? 'GET' : req.method;
    const route = routes.find(route => route.method===method && route.pattern.test(req.path));
    const scopedPlayer = req.path!=='/api/player-detail' || req.can('players') || req.query.rpsOnly==='1';
    const scopedRoster = req.path!=='/api/participants' || req.can('participants') || req.query.purpose==='prediction';
    if (!permits(req.auth,route) || !scopedPlayer || !scopedRoster) return deny(res,403,'この機能を利用する権限がありません。');
    req.authRoute = route;
    req.recheckPermission = async () => {
      const latest = await lookup(pool,req.authToken);
      return permits(latest,route) && accessVersion(latest)===accessVersion(req.auth);
    };
    next();
  });

  app.use(json,(req,res,next) => {
    const deleting = req.authRoute.deletes?.(req.body);
    if (deleting && req.auth.role!=='admin') return deny(res,403,'管理者権限が必要です。');
    req.authDeleting = Boolean(deleting);
    next();
  });
  // Audit only allowlisted mutations and identifiers.
  app.use((req,res,next) => {
    req.auditMutation = async (db, data) => {
      const {operation,target,details}=mutationAudit(req,data);
      if (!operation) return;
      try {await audit(db,req.auth.id,operation,target,true,details);}
      catch {
        req.auditWriteFailed=true;
        throw problem(503,'操作履歴を保存できなかったため、変更を取り消しました。');
      }
      req.auditRecorded=true;
    };
    const sendJson = res.json;
    res.json = function (body) {
      if (res.statusCode >= 500 && body && Object.hasOwn(body,'detail')) {
        const {detail,...safe} = body;
        body = safe;
      }
      const {operation,target,details}=mutationAudit(req,body);
      if (req.auditWriteFailed) {
        return sendJson.call(this.status(503),{success:false,error:'操作履歴を保存できなかったため、変更を取り消しました。'});
      }
      if (!operation || (req.auditRecorded && this.statusCode<400 && body?.success!==false)) return sendJson.call(this,body);
      audit(pool,req.auth.id,operation,target,this.statusCode<400 && body?.success!==false,details)
        .then(() => sendJson.call(this,body))
        .catch(() => { console.error('Audit write failed'); denyRaw(this,sendJson); });
      return this;
    };
    next();
  });

  async function cleanup() {
    try {
      await pool.query('DELETE FROM auth_sessions WHERE expires_at<=now()');
      await pool.query('DELETE FROM auth_login_limits WHERE expires_at<=now()');
      await pool.query("DELETE FROM auth_audit WHERE created_at < now()-($1::integer * interval '1 day')",[retention]);
    } catch { console.error('Auth cleanup failed'); }
  }
  const timer = setInterval(cleanup,3600000);
  timer.unref();
  return cleanup;
}

function visibleAuditDetails(details) {
  if (!details || typeof details!=='object') return null;
  const result={};
  for (const key of ['id','deckId','archiveId','memoEventId','playerId','year']) {
    if (/^\d{1,19}$/.test(String(details[key]))) result[key]=details[key];
  }
  for (const key of ['shopId','eventId','seq']) {
    if (typeof details[key]==='string' && /^[\w:-]{1,80}$/.test(details[key])) result[key]=details[key];
  }
  if (validId(details.dmpId)) result.dmpId=details.dmpId;
  if (['manual','auto'].includes(details.mode)) result.mode=details.mode;
  if (['create','confirm','cancel'].includes(details.action)) result.action=details.action;
  for (const key of ['active','limited']) if (typeof details[key]==='boolean') result[key]=details[key];
  if (['user','admin'].includes(details.role)) result.role=details.role;
  if (['cli','local-preview'].includes(details.source)) result.source=details.source;
  if (details.permissions && typeof details.permissions==='object') {
    result.permissions=Object.fromEntries(Object.entries(details.permissions)
      .filter(([key,value])=>Object.hasOwn(features,key) && (value==='view'||(value==='edit'&&features[key][1]))));
  }
  return Object.keys(result).length ? result : null;
}

function mutationAudit(req,body) {
  let operation = req.authRoute.operation;
  if (req.authDeleting) operation = 'data.delete';
  if (req.authImplicitWrite) operation = 'players.import';
  if ((operation==='results.import' && !req.can('results',true)) ||
      (operation==='matching.load' && !req.can('matching',true))) operation = null;
  const details = {};
  for (const key of ['id','dmpId','shopId','eventId','seq','year','archiveId','memoEventId','deckId','mode','action','playerId']) {
    details[key]=req.body?.[key] ?? req.params?.[key] ?? body?.[key];
  }
  return {operation,target:req.authRoute.path,details:visibleAuditDetails(details)};
}

function accessVersion(account) {
  return digest(JSON.stringify([account.id, account.role, account.must_change,
    Object.entries(account.permissions).sort()]));
}

function denyRaw(res,json) {
  if (!res.headersSent) json.call(res.status(503),{success:false,error:'操作履歴を保存できませんでした。再操作の前に現在の状態をご確認ください。'});
}

async function requireOtherAdmin(db,id) {
  const {rowCount} = await db.query("SELECT 1 FROM auth_accounts WHERE role='admin' AND active AND id<>$1 LIMIT 1",[id]);
  if (!rowCount) throw problem(409,'最後の有効な管理者は停止・降格できません。');
}

function authError(error,req,res,next) {
  if (res.headersSent) return next(error);
  const status = [400,401,403,404,409,413,429].includes(error.status) ? error.status : 500;
  if (status===500) console.error('Request failed',error.code || '');
  return deny(res,status,error.type==='entity.parse.failed'?'JSONが不正です。':
    error.type==='entity.too.large'?'リクエストが大きすぎます。':
    status===500?'処理に失敗しました。':error.message);
}

module.exports = {installAuth,authError};
