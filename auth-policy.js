const features = {
  participants: ['参加表明者取得'],
  prediction: ['母数予測', true],
  walkIn: ['当日枠予想', true],
  checkin: ['チェックイン連携'],
  results: ['大会結果取得・登録', true],
  history: ['使用デッキ記録', true],
  events: ['大会一覧'],
  usage: ['環境使用率分析'],
  bestFour: ['ベスト4使用率分析'],
  winrate: ['勝率分析'],
  players: ['プレイヤー検索・登録', true],
  decks: ['デッキマスター管理', true],
  matching: ['対戦表・デッキメモ管理', true],
  drafts: ['仮デッキ登録', true],
  memoArchives: ['デッキメモアーカイブ', true],
  matchingArchives: ['対戦表アーカイブ', true],
  rps: ['じゃんけん記録', true]
};

const routes = [];
function add(method, paths, feature, access = 'view', operation, options = {}) {
  for (const path of paths.split(' ')) {
    const pattern = new RegExp('^/api/' + path.replaceAll(':id', '([^/]+)') + '$');
    routes.push({method, path: '/api/' + path, pattern, feature, access, operation, ...options});
  }
}
add('POST', 'participants', {any:['participants','prediction']});
add('GET', 'walk-in walk-in/candidates walk-in/event', 'walkIn');
add('PUT', 'walk-in', 'walkIn', 'edit', 'walkIn.save');
add('POST', 'walk-in/confirm', 'walkIn', 'edit', 'walkIn.confirm');
add('POST', 'walk-in/verify-result', 'walkIn', 'view', 'walkIn.verify', {requires:['results']});
add('POST', 'checkin-participants', 'checkin');
add('PUT', 'event-deck-prediction', 'prediction', 'edit', 'prediction.save', {deletes: body => body?.mode==='auto'});
add('PUT', 'checkin-prediction', 'prediction', 'edit', 'prediction.save', {requires:['checkin'],deletes:body=>body?.mode==='auto'});
add('GET', 'events', 'events');
add('GET', 'event-results event-results-view', 'results');
add('POST', 'event-detail event-result', 'results');
add('POST', 'event-result-from-detail', 'results', 'view', 'results.import');
add('GET', 'deck-history', 'history');
add('POST', 'deck-history', 'history', 'edit', 'history.save');
add('GET', 'event-deck-summary', 'usage');
add('GET', 'deck-period-summary deck-trends', 'usage');
add('GET', 'best-four', 'bestFour');
add('GET', 'player-detail', {any:['players','rps']});
add('GET', 'player-search', {any: ['players', 'rps']});
add('POST', 'players participants/import', 'players', 'edit', 'players.save');
add('GET', 'decks', {any: ['decks', 'history', 'prediction', 'matching', 'winrate', 'matchingArchives', 'memoArchives']});
add('POST', 'decks deck-aliases', 'decks', 'edit', 'decks.save');
add('PUT', 'decks/:id decks/:id/formats decks/:id/image', 'decks', 'edit', 'decks.save');
add('POST', 'decks/:id/image/upload', 'decks', 'edit', 'decks.image');
add('POST', 'decks/:id/merge events/reset deck-memo/archives/:id/reset matching-archives/:id/delete', null, 'admin', 'data.delete');
add('POST', 'deck-memo/matching', 'matching', 'view', 'matching.load');
add('PUT', 'deck-memo', 'matching', 'edit', 'matching.save', {deletes: body=>body?.deckId===null});
add('PUT', 'deck-memo/player-mapping', 'matching', 'edit');
add('GET', 'deck-memo/state deck-memo/events', 'matching');
add('GET', 'deck-memo/table-drafts', ['matching', 'drafts']);
add('POST', 'deck-memo/table-drafts', ['matching','drafts'], 'edit', 'drafts.save', {deletes:body=>body?.action==='cancel'});
add('GET', 'deck-memo/archives deck-memo/archives/:id', 'memoArchives');
add('POST', 'deck-memo/archives', 'memoArchives', 'edit', 'memoArchives.save', {requires:['matching']});
add('POST', 'deck-memo/import-preview', ['results', 'memoArchives','history']);
add('POST', 'deck-memo/import', 'history', 'edit', 'memoArchives.import', {requires:['results','memoArchives']});
add('POST', 'deck-memo/provisional-results', 'results', 'edit', 'results.provisional', {requires:['memoArchives']});
add('GET', 'matching-archives matching-archives/:id', 'matchingArchives');
add('POST', 'matching-archives', ['matchingArchives','matching'], 'edit', 'matchingArchives.save');
add('GET', 'winrate/events winrate/summary winrate/search-matches winrate/matchup', 'winrate');
add('GET', 'rps/records rps/guests/:id', 'rps');
add('POST', 'rps/records', 'rps', 'edit', 'rps.create');
add('PUT', 'rps/records/:id', 'rps', 'edit', 'rps.update');

function can(account, feature, edit = false) {
  return Boolean(account && (account.role === 'admin' ||
    (Object.hasOwn(features, feature) && Object.hasOwn(account.permissions, feature) &&
      (!edit || (features[feature][1] && account.permissions[feature] === 'edit')))));
}

function permits(account, route) {
  if (!account || account.must_change || !route) return false;
  if (account.role === 'admin') return true;
  if (route.access === 'admin' || route.requires?.some(key=>!can(account,key))) return false;
  const edit = route.access === 'edit';
  if (route.feature.any) return route.feature.any.some(key => can(account, key, edit));
  return [route.feature].flat().every(key => can(account, key, edit));
}

module.exports = {features, routes, can, permits};
