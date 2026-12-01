const {readFileSync} = require('node:fs');
const path = require('node:path');

async function installLegacySchema(db) {
  await db.exec(readFileSync(path.join(__dirname,'../fixtures/legacy-schema.sql'),'utf8'));
  for (const file of [
    '001_event_results.sql',
    '002_event_deck_predictions.sql',
    '003_deck_memos.sql',
    '004_deck_memo_archives.sql',
    '005_tcg_meister_memos.sql',
    '006_event_images.sql',
    '007_deck_images.sql',
    '008_event_formats.sql',
    '009_explicit_event_format.sql',
    '010_deck_formats.sql',
    '011_rock_paper_scissors.sql',
    '012_provisional_event_results.sql',
    '013_matching_archives.sql',
    '014_rps_ties.sql',
    '015_table_deck_drafts.sql',
    '016_checkin_predictions.sql',
  ]) await db.exec(readFileSync(path.join(__dirname,'../../migrations',file),'utf8'));
}
module.exports = {installLegacySchema};
