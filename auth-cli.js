const {readFileSync} = require('node:fs');
const path = require('node:path');
const {Pool} = require('pg');
const {temporaryPassword, hashPassword, validPassword, validId, handleName, transaction, audit, problem} = require('./auth-store');

async function run() {
  const [command,dmpId,input,option,...extra] = process.argv.slice(2);
  const passwordFromStdin = command==='bootstrap' && option==='--password-stdin';
  if (extra.length || (option && !passwordFromStdin) || (passwordFromStdin && !input)) {
    throw problem(400,'Usage: node auth-cli.js bootstrap DMP_ID HN --password-stdin');
  }
  if (!['migrate','bootstrap','recover'].includes(command) ||
      (command!=='migrate' && !validId(dmpId))) {
    throw problem(400,'Usage: node auth-cli.js migrate | bootstrap DMP_ID [HN] | recover DMP_ID [HN]');
  }
  if (!process.env.DATABASE_URL) throw problem(400,'DATABASE_URL is required.');
  if (command!=='migrate' && !passwordFromStdin && !process.stdout.isTTY) {
    throw problem(400,'Run this command in an interactive terminal to display the temporary password.');
  }
  const pool = new Pool({connectionString:process.env.DATABASE_URL});
  try {
    if (command==='migrate') {
      await pool.query(readFileSync(path.join(__dirname,'migrations/017_auth.sql'),'utf8'));
      console.log('Auth migration applied.');
      return;
    }
    const password = passwordFromStdin ? readFileSync(0,'utf8').replace(/\r?\n$/,'') : temporaryPassword();
    if (passwordFromStdin && (!validPassword(password) || /[\r\n]/.test(password))) {
      throw problem(400,'Enter one password of at least 8 characters and at most 256 bytes.');
    }
    const hash = await hashPassword(password);
    await transaction(pool,async db => {
      await db.query('SELECT pg_advisory_xact_lock(701946221)');
      const {rows} = await db.query('SELECT id,role,handle_name FROM auth_accounts WHERE dmp_id=$1 FOR UPDATE',[dmpId]);
      const existing = rows[0];
      if (command==='bootstrap') {
        const admins = await db.query("SELECT 1 FROM auth_accounts WHERE role='admin' LIMIT 1");
        if (admins.rowCount) throw problem(409,'An admin already exists. Use recover for existing administrators.');
        if (existing) throw problem(409,'DMP ID is already registered.');
      } else if (existing?.role!=='admin') {
        throw problem(409,'Recovery requires an existing administrator account.');
      }
      if (existing) {
        await db.query('UPDATE auth_accounts SET active=true,must_change=true,password_hash=$2 WHERE id=$1',[existing.id,hash]);
        await db.query('DELETE FROM auth_sessions WHERE account_id=$1',[existing.id]);
      } else {
        const name = await handleName(db,dmpId,input);
        if (passwordFromStdin && name!==input.trim()) {
          throw problem(409,'The handle name in the player database differs from the requested name.');
        }
        const created=await db.query(`INSERT INTO auth_accounts(dmp_id,handle_name,role,password_hash)
          VALUES ($1,$2,'admin',$3) RETURNING role,active,must_change`,[dmpId,name,hash]);
        const account=created.rows[0];
        if (account.role!=='admin' || !account.active || !account.must_change) {
          throw problem(409,'Administrator flags did not match the requested state.');
        }
      }
      await audit(db,null,command==='recover'?'account.password-reset':'account.create',dmpId,true,{source:'cli'});
    });
    if (passwordFromStdin) console.log('Administrator created and verified (active, password change required).');
    else console.log('Temporary password (displayed once): '+password);
  } finally {
    await pool.end();
  }
}
run().catch(error=>{
  console.error(error.status ? error.message : 'Auth operation failed ('+(error.code||'unexpected error')+').');
  process.exitCode=1;
});
