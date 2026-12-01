const {createHash, randomBytes, scrypt, timingSafeEqual} = require('node:crypto');
const {promisify} = require('node:util');
const derive = promisify(scrypt);
const sessionSeconds = 90 * 86400;
const dummy = '0'.repeat(32) + ':' + '0'.repeat(128);
const digest = value => createHash('sha256').update(value).digest('hex');
const temporaryPassword = () => randomBytes(24).toString('base64url');
const validId = value => typeof value === 'string' && /^[0-9]{1,50}$/.test(value);
const validPassword = value => typeof value === 'string' && [...value].length >= 8 && Buffer.byteLength(value) <= 256 && !value.includes('\0');
const problem = (status, message) => Object.assign(new Error(message), {status});

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await derive(password, salt, 64, {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024});
  return salt + ':' + key.toString('hex');
}

async function verifyPassword(password, hash = dummy) {
  const actual = await hashPassword(password, hash.split(':')[0]);
  return timingSafeEqual(Buffer.from(actual), Buffer.from(hash));
}

async function transaction(pool, work) {
  const db = await pool.connect();
  let releaseError;
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    db.release(releaseError);
  }
}

async function audit(db, actor, operation, target, success, details = null) {
  await db.query('INSERT INTO auth_audit(actor_id, operation, target, success, details) VALUES ($1,$2,$3,$4,$5)',
    [actor, operation, target, success, details]);
}

async function createSession(db, id, expiresAt = null) {
  const token = randomBytes(32).toString('base64url');
  const {rows} = await db.query(`INSERT INTO auth_sessions(token_hash, account_id, expires_at)
    VALUES ($1,$2,COALESCE($3::timestamptz, now() + ($4::integer * interval '1 second'))) RETURNING expires_at`,
    [digest(token), id, expiresAt, sessionSeconds]);
  return {token, expires: rows[0].expires_at};
}

async function lookup(db, token) {
  if (!token) return null;
  const {rows} = await db.query(`SELECT a.id,a.dmp_id,a.handle_name,a.role,a.must_change,s.expires_at,
    COALESCE((SELECT jsonb_object_agg(feature, CASE WHEN can_edit THEN 'edit' ELSE 'view' END)
      FROM auth_permissions WHERE account_id=a.id), '{}'::jsonb) AS permissions
    FROM auth_sessions s JOIN auth_accounts a ON a.id=s.account_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND a.active`, [digest(token)]);
  return rows[0] || null;
}

async function handleName(db, id, input) {
  if (input != null && typeof input !== 'string') throw problem(400, 'ハンドルネームが不正です。');
  const known = (await db.query('SELECT handle_name FROM players WHERE dmp_id=$1', [id])).rows[0];
  const name = (known?.handle_name || input || '').trim();
  if (!name || [...name].length > 100 || /[\x00-\x1f\x7f]/.test(name)) {
    throw problem(400, 'ハンドルネームを入力してください。');
  }
  return name;
}

module.exports = {digest, temporaryPassword, validId, validPassword, problem,
  hashPassword, verifyPassword, transaction, audit, createSession, lookup, handleName};
