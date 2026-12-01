const fs = require('node:fs');
const { Pool } = require('pg');
const { validId, validPassword, handleName } = require('./auth-store');

const admin = Object.freeze({ dmpId: '68151', handleName: 'るなかす' });
const tables = ['auth_accounts', 'auth_permissions', 'auth_sessions', 'auth_login_limits', 'auth_audit'];
const steps = [
  '入力ファイルの読み込み', '仮パスワードの要件確認', 'DBへの接続', 'TLS接続の確認',
  '接続先の照合', '認証用テーブル5個の存在確認', '既存アカウントの確認',
  'DMP IDの確認', 'HNの照合', '初期管理者CLIの実行条件'
];

class PreflightError extends Error {}

function requireCheck(condition, reason) {
  if (!condition) throw new PreflightError(reason);
}

function readInput(filename) {
  let fd;
  try {
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    requireCheck(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0,
      '入力には現在のユーザーだけがアクセスできる通常ファイルが必要です。');
    requireCheck(stat.size > 0 && stat.size <= 8192, '入力ファイルのサイズが範囲外です。');
    const [raw, password, ending, ...extra] = fs.readFileSync(fd, 'utf8').split('\n');
    requireCheck(raw && password && ending === '' && !extra.length, '接続URLと仮パスワードを各1行に入力してください。');
    return { raw, password };
  } catch (error) {
    if (error instanceof PreflightError) throw error;
    throw new PreflightError('指定の入力ファイルを開けないか、読み取れません。');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function productionTarget(raw, expectedDatabase) {
  let url;
  try { url = new URL(raw); }
  catch { throw new PreflightError('接続URLの形式が不正です。'); }
  requireCheck(['postgresql:', 'postgres:'].includes(url.protocol) &&
    url.hostname.endsWith('.neon.tech') && !url.hostname.includes('-pooler') &&
    url.username && url.password && !url.hash, '認証情報付きのNeon直接接続URLが必要です。');
  let database;
  try { database = decodeURIComponent(url.pathname.slice(1)); }
  catch { throw new PreflightError('接続URLのデータベース名の形式が不正です。'); }
  requireCheck(expectedDatabase && database === expectedDatabase,
    '接続URLのデータベース名が検証済みバックアップと一致しません。');
  const binding = url.searchParams.get('channel_binding');
  url.search = '';
  url.searchParams.set('sslmode', 'verify-full');
  if (['require', 'prefer'].includes(binding)) url.searchParams.set('channel_binding', binding);
  return { connectionString: url.toString(), database, host: url.hostname };
}

function connectionFailure(error) {
  if (['28P01','28000'].includes(error.code)) return 'DB接続の認証に失敗しました。';
  if (error.code === '3D000') return '指定のデータベースが見つかりません。';
  if (/CERT|TLS|SSL|SELF_SIGNED/.test(error.code || '')) return 'TLSの確立または証明書検証に失敗しました。';
  if (['ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ECONNREFUSED'].includes(error.code)) return 'DNS解決またはネットワーク接続に失敗しました。';
  return 'DB接続を確立できませんでした。';
}

async function preflight({ filename, prepareTarget, report }) {
  let next = 0;
  let pool, db;
  async function check(work) {
    const label = steps[next++];
    try {
      const value = await work();
      report(label, '成功');
      return value;
    } catch (error) {
      report(label, '失敗', error instanceof PreflightError ? error.message : '確認処理に失敗しました。');
      throw new PreflightError('事前照合で停止しました。');
    }
  }

  try {
    const { raw, password } = await check(() => readInput(filename));
    await check(() => requireCheck(validPassword(password) && !/[\r\n]/.test(password),
      '仮パスワードは8文字以上、256バイト以下の1行で入力してください。'));
    const target = await check(async () => {
      const prepared = prepareTarget(raw);
      pool = new Pool({ connectionString: prepared.connectionString, connectionTimeoutMillis: 15000, max: 1,
        ...(prepared.ssl ? {ssl: prepared.ssl} : {}) });
      try { db = await pool.connect(); }
      catch (error) { throw new PreflightError(connectionFailure(error)); }
      return prepared;
    });
    await check(() => {
      const stream = db.connection.stream;
      requireCheck(stream.encrypted === true && stream.authorized === true,
        'クライアントから接続先までのTLS暗号化とサーバー証明書認証を確認できません。');
    });
    await check(async () => {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=public,pg_catalog; SET LOCAL statement_timeout='15s'");
      const {rows:[row]} = await db.query('SELECT current_database() AS name');
      requireCheck(row.name === target.database && db.connectionParameters.host === target.host,
        '実際のデータベース名または接続エンドポイントが照合条件と一致しません。');
    });
    await check(async () => {
      const {rows} = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1)", [tables]);
      const missing = tables.filter(table => !rows.some(row => row.tablename === table));
      requireCheck(!missing.length, '不足テーブル '+missing.join(', '));
    });
    await check(async () => {
      const {rows:[row]} = await db.query(`SELECT EXISTS(SELECT 1 FROM public.auth_accounts WHERE role='admin') AS admin,
        EXISTS(SELECT 1 FROM public.auth_accounts WHERE dmp_id=$1) AS duplicate`, [admin.dmpId]);
      requireCheck(!row.duplicate, '指定DMP IDのアカウントがすでに存在します。');
      requireCheck(!row.admin, '既存の管理者アカウントが存在します。');
    });
    const player = await check(async () => {
      requireCheck(validId(admin.dmpId), '指定DMP IDの形式が無効です。');
      const {rows} = await db.query('SELECT handle_name FROM public.players WHERE dmp_id=$1', [admin.dmpId]);
      requireCheck(rows.length === 1, '既存選手DBに指定DMP IDと完全一致する選手を1件確認できません。');
      return rows[0];
    });
    await check(async () => {
      requireCheck(typeof player.handle_name === 'string' && player.handle_name.trim(),
        '既存選手DBのHNが未登録または空白のみです。');
      let effective;
      try { effective = await handleName(db, admin.dmpId, admin.handleName); }
      catch { throw new PreflightError('既存HNがCLIの形式要件に適合しません。'); }
      const expected = admin.handleName.trim();
      if (effective !== expected) {
        const variant = effective.normalize('NFC') === expected.normalize('NFC') ? 'Unicodeの正規化形式に差があります。'
          : effective.normalize('NFKC') === expected.normalize('NFKC') ? '全角・半角などの互換表記に差があります。'
          : '前後の空白を除いても文字列が一致しません。';
        throw new PreflightError('HNがCLIの完全一致条件を満たしません。'+variant);
      }
    });
    await check(async () => {
      requireCheck(fs.statSync(require.resolve('./auth-cli')).isFile(), '初期管理者CLIを利用できません。');
      const {rows:[row]} = await db.query(`SELECT
        current_setting('default_transaction_read_only') = 'off' AND NOT pg_is_in_recovery() AS writable,
        has_schema_privilege('public','USAGE') AND
        has_table_privilege('public.auth_accounts','SELECT') AND
        has_table_privilege('public.auth_accounts','INSERT') AND
        has_table_privilege('public.auth_accounts','UPDATE') AND
        has_table_privilege('public.auth_audit','INSERT') AS permissions`);
      requireCheck(row.writable, '接続先またはロールのデフォルトが読み取り専用です。');
      requireCheck(row.permissions, '初期管理者CLIが必要とするスキーマ・テーブル権限を確認できません。');
    });
    return { connectionString: target.connectionString, password };
  } catch (error) {
    for (; next < steps.length; next++) report(steps[next], '未実施', '先行項目で停止しました。');
    throw error;
  } finally {
    try {
      if (db) {
        let failure;
        try { await db.query('ROLLBACK'); }
        catch (error) { failure = error; }
        finally { db.release(failure); }
      }
    } finally {
      if (pool) await pool.end();
    }
  }
}

module.exports = { preflight, productionTarget, admin };
