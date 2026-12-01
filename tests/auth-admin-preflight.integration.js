const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { preflight, productionTarget, admin } = require('../auth-admin-preflight');
const { temporaryPassword } = require('../auth-store');

test('production input accepts a direct Neon target only and enforces certificate verification', () => {
  const sample = 'postgresql://fixture:fixture@ep-test.neon.tech/verified';
  assert.match(productionTarget(sample, 'verified').connectionString, /sslmode=verify-full/);
  assert.throws(() => productionTarget(sample, 'different'), /一致しません/);
  assert.throws(() => productionTarget(sample.replace('ep-test', 'ep-test-pooler'), 'verified'), /直接接続/);
});

test('administrator preflight uses read-only PostgreSQL and reports the exact stop stage',
  { skip: process.env.AUTH_PREFLIGHT_LOCAL !== '1' }, async () => {
    const dir = process.env.AUTH_PREFLIGHT_DIR;
    assert.match(dir, /^\/tmp\/dmp-admin-preflight-test\.[A-Za-z0-9]+$/);
    const input = path.join(dir, 'input');
    const password = temporaryPassword();
    const ssl = { ca: fs.readFileSync(path.join(dir, 'server.crt'), 'utf8'), rejectUnauthorized: true };
    const connectionString = 'postgresql://fixture@localhost:55495/preflight_fixture';
    const target = { connectionString, host: 'localhost', database: 'preflight_fixture', ssl };
    const db = new Pool({ connectionString, ssl });
    function write(pass = password) { fs.writeFileSync(input, connectionString+'\n'+pass+'\n', {mode:0o600}); }
    async function verify(label, reason, overrides) {
      const reports=[];
      const run=preflight({filename:input,prepareTarget:()=>({...target,...overrides}),report:(...line)=>reports.push(line)});
      if (label) {
        await assert.rejects(run);
        const failed=reports.find(([,result])=>result==='失敗');
        assert.equal(failed?.[0],label);
        assert.match(failed[2],reason);
        assert.ok(reports.slice(reports.indexOf(failed)+1).every(([,result])=>result==='未実施'));
      } else {
        await run;
        assert.ok(reports.every(([,result])=>result==='成功'));
      }
      assert.equal(reports.length,10);
      assert.ok(!JSON.stringify(reports).includes(password));
    }
    try {
      await db.query('CREATE TABLE players (dmp_id text PRIMARY KEY,handle_name text)');
      await db.query('INSERT INTO players VALUES ($1,$2)',[admin.dmpId,'　'+admin.handleName+' ']);
      await db.query(fs.readFileSync(path.join(__dirname,'../migrations/017_auth.sql'),'utf8'));
      await verify('入力ファイルの読み込み',/読み取れません/);
      write(password.slice(0,7));
      await verify('仮パスワードの要件確認',/8文字/);
      write();
      await verify('DBへの接続',/ネットワーク/, {connectionString:connectionString.replace('55495','1')});
      await verify('TLS接続の確認',/証明書認証/, {connectionString:connectionString+'?sslmode=disable',ssl:undefined});
      await verify('接続先の照合',/一致しません/, {database:'different'});
      await db.query('ALTER TABLE auth_sessions RENAME TO fixture_sessions');
      await verify('認証用テーブル5個の存在確認',/auth_sessions/);
      await db.query('ALTER TABLE fixture_sessions RENAME TO auth_sessions');
      await db.query("INSERT INTO auth_accounts(dmp_id,handle_name,role,password_hash) VALUES ('1','other','admin','fixture')");
      await verify('既存アカウントの確認',/管理者アカウント/);
      await db.query("DELETE FROM auth_accounts WHERE dmp_id='1'");
      await db.query('UPDATE players SET dmp_id=$1',['0'+admin.dmpId]);
      await verify('DMP IDの確認',/完全一致/);
      await db.query('UPDATE players SET dmp_id=$1,handle_name=$2',[admin.dmpId,'るなかず']);
      await verify('HNの照合',/文字列が一致しません/);
      await db.query('UPDATE players SET handle_name=$1',[admin.handleName+'\u200b']);
      await verify('HNの照合',/文字列が一致しません/);
      await db.query('UPDATE players SET handle_name=$1',['　'+admin.handleName+' ']);
      await verify('初期管理者CLIの実行条件',/読み取り専用/,
        {connectionString:connectionString+'?options=-c%20default_transaction_read_only%3Don'});
      await verify();
      assert.equal((await db.query('SELECT count(*)::int AS count FROM auth_accounts')).rows[0].count,0);
    } finally {
      await db.end();
    }
  });
