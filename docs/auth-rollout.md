# ログイン・ユーザー別権限管理

## 実装とデータ構成

- DMP ID と本ツール専用パスワードでログインする。DMP ID は文字列として扱い、選手 DB の先頭ゼロを保持する。同じ ID のアカウントは一意制約で拒否する。発行時に選手 DB の HN を取得し、見つからなければ手入力を使う。アカウントは選手 DB の外部キーに依存しない。
- 管理者は全機能を利用できる。一般ユーザーは付与済みの機能のみを利用できる。閲覧を許可した機能を権限テーブルに保存し、同じ行のフラグで編集の可否を区別する。一般ユーザーの発行時・機能追加時の既定値は権限なし。停止・降格が並行しても最後の有効な管理者を残すため、管理者の変更と CLI 操作を PostgreSQL のトランザクションロックで直列化する。
- 発行とリセットでランダムな仮パスワードを一度だけ返す。初回と再発行後は変更を必須とする。変更時は8文字以上・256バイト以下とし、長く固有のパスワードを案内する。既存ハッシュと CLI を含む仮パスワードの生成方式は維持する。scrypt で個別ソルト付きハッシュを保存し、ログイン失敗時のメッセージを統一する。試行制限は DB 上で IP ごとに 5 分で 20 回、全体で 300 回。パスワード変更の試行枠はログインと独立する。
- 256 ビットのランダムなセッショントークンの SHA-256 ハッシュを PostgreSQL に保存する。ログイン時点から 90 日で絶対失効する。通常のパスワード変更では元の期限を維持し、全セッションを削除して現在のブラウザー用のセッションを発行する。停止・リセットは全セッション、ログアウトは対象セッションを削除する。起動時と稼働中 1 時間ごとに期限切れのセッション、試行制限行、保存期間を過ぎた履歴を削除する。
- 各リクエストで DB のアカウント状態と権限を照合する。サーバーはメソッドとパスの許可リストを使い、未認証 API に 401、権限不足と未定義 API に 403 を返す。ブラウザーは通信時、画面復帰時、表示中 10 秒ごとに状態を確認し、変更を検知すると DOM と通信を破棄して遷移する。対戦表の SSE はハートビートおよび変更配信の直前にも権限を確認する。
- Cookie は HttpOnly、SameSite=Lax、本番では Secure と `__Host-` 接頭辞を使用する。Render 本番では直前のプロキシ 1 ホップを信頼する。書き込みには同一オリジン用のカスタムヘッダーを要求し、ブラウザーのクロスサイト通信を拒否する。認証情報を Web Storage に保存しない。CSP、`no-store`、静的ファイルの許可リスト、SQL パラメーターと入力検証を使う。旧 `/api/setup-db` と `/api/db-test` の処理を撤去した。
- ログイン成否と最終ログイン日時、アカウント操作、パスワード変更・再発行、業務データの変更を記録する。履歴画面は操作・DMP ID・HN・日付で全件を絞り込み、新しい順に50件ずつ表示する。PCは表、スマートフォンは一覧で、詳細は折りたたむ。閲覧・検索・母数予測の計算は履歴対象外。安全な対象キーと操作の結果を保存する。

| テーブル | 保存する情報 |
| --- | --- |
| `auth_accounts` | DMP ID、HN、種別、停止状態、初回変更フラグ、パスワードハッシュ、作成・最終ログイン日時 |
| `auth_permissions` | アカウント ID、機能キー、編集可否 |
| `auth_sessions` | トークンハッシュ、アカウント ID、失効日時 |
| `auth_login_limits` | 試行枠のキー、件数、有効期限 |
| `auth_audit` | 操作者、操作種別、対象、結果、許可された変更情報、日時。ログイン履歴とも共用 |

[017_auth.sql](../migrations/017_auth.sql) は既存業務テーブルの定義や行に手を加えず、認証用テーブルとインデックスをトランザクション内で作成する。ローカルでは既存スキーマに対する再実行を確認済み。

## 機能と API の対応

全パスの先頭は `/api/`。GET と同じ認可を HEAD に適用する。機能定義とメソッド・パスの対応は [auth-policy.js](../auth-policy.js) を参照。複数の機能にまたがる操作に必要な追加権限は下記に示す。

| 機能 | 閲覧・利用 | 編集・登録・保存 |
| --- | --- | --- |
| 参加表明者取得 | POST `participants` | 選手登録権限がある場合は取得時に選手 DB も更新 |
| 母数予測 | POST `participants?purpose=prediction` と許可済みのチェックインデータ | PUT `event-deck-prediction`、`checkin-prediction`（後者はチェックイン利用も必要） |
| チェックイン連携 | POST `checkin-participants` | — |
| 大会結果 | GET `event-results`、`event-results-view`。POST `event-detail`、`event-result`、`event-result-from-detail` | POST `event-result-from-detail` は編集権限がある場合に公式結果を保存。保存済みメモの仮反映にはメモアーカイブ閲覧も必要 |
| 使用デッキ記録 | GET `deck-history` | POST `deck-history`。メモから取り込む場合は大会結果とメモアーカイブの閲覧も必要 |
| 大会一覧 | GET `events` | 削除は管理者のみ |
| 環境使用率分析 | GET `event-deck-summary`、`deck-period-summary`、`deck-trends` | — |
| ベスト4使用率分析 | GET `best-four` | — |
| 勝率分析 | GET `winrate/events`、`winrate/summary`、`winrate/search-matches`、`winrate/matchup` | — |
| プレイヤー検索・登録 | GET `player-search`、`player-detail` | POST `players`、`participants/import` |
| デッキマスター管理 | GET `decks` | POST `decks`、`deck-aliases`、`decks/:id/image/upload`。PUT `decks/:id`、`decks/:id/formats`、`decks/:id/image` |
| 対戦表・デッキメモ管理 | GET `deck-memo/state`、`deck-memo/events`。POST `deck-memo/matching` | POST `deck-memo/matching` は編集権限がある場合に大会と対戦表メタデータを保存。PUT `deck-memo`、`deck-memo/player-mapping`（既存無効ハンドラー） |
| 仮デッキ登録 | GET `deck-memo/table-drafts`（対戦表・メモの閲覧も必要） | POST 同パス（対戦表・メモの編集も必要） |
| デッキメモアーカイブ | GET `deck-memo/archives`、`deck-memo/archives/:id`。大会結果・使用デッキの閲覧と合わせて POST `deck-memo/import-preview` | POST `deck-memo/archives`（対戦表・メモの閲覧も必要）。POST `deck-memo/import`、`deck-memo/provisional-results` の書き込みにはそれぞれ使用デッキ記録、大会結果の編集も必要 |
| 対戦表アーカイブ | GET `matching-archives`、`matching-archives/:id` | POST `matching-archives`（対戦表・メモの編集も必要） |
| じゃんけん記録 | GET `rps/records`、`rps/guests/:id`、`player-search`、`player-detail?rpsOnly=1` | POST `rps/records`、PUT `rps/records/:id` |

- 管理者専用の削除は POST `decks/:id/merge`、`events/reset`、`deck-memo/archives/:id/reset`、`matching-archives/:id/delete`。既存の予測上書き解除、デッキメモ解除、仮デッキ登録取消も管理者専用。
- 管理者 API は GET `admin/accounts`、`admin/player-name`、`admin/audit` と POST `admin/accounts`、`admin/accounts/:id/permissions`、`admin/accounts/:id/status`、`admin/accounts/:id/reset`。
- アカウント API は POST `auth/login`、GET `auth/me`、POST `auth/password`、`auth/logout`。公開 URL はログイン画面、ログイン API、`/healthz`、ログイン用の CSS・ロゴ・JS。
- 共通 API は許可に応じてレスポンスを絞る。大会一覧の順位・個人別デッキ、参加者 API の予測・個人履歴、プレイヤー詳細のじゃんけんデータ、対戦表通信の仮登録、結果表示の仮反映に個別条件を適用する。デッキ選択が必要な機能には共通マスターを提供し、使用数とその順序には環境使用率分析の許可が必要。分析権限には分析画面に必要な参照データを含む。勝率詳細からアーカイブを開くには対戦表アーカイブ閲覧も必要。

## 環境変数

| 変数 | 設定 |
| --- | --- |
| `DATABASE_URL` | Render 用の既存 Neon 接続 URL。TLS の接続設定に `sslmode=verify-full` を使う。管理用 CLI とバックアップには Neon の直接接続 URL を使う |
| `NODE_ENV` | 本番は `production`。Render の `RENDER=true` でも本番 Cookie を有効にする |
| `PORT` | Render の指定を継続使用 |
| `AUTH_AUDIT_RETENTION_DAYS` | 任意。既定は 365 日 |
| `SUPABASE_URL`、`SUPABASE_SECRET_KEY`、`SUPABASE_STORAGE_BUCKET` | 既存のカード画像アップロードを使う場合に継続使用 |

## 本番反映手順

本番の操作は承認後に行う。まず既存環境を記録し、Git 連携の自動デプロイ設定を確認する。接続先を Neon Console で照合し、Node.js 22 以上と PostgreSQL クライアントを備えた管理端末を使う。Render 無料 Web Service は SSH とダッシュボードの Shell を提供しないため、CLI は管理端末から実行する。 [Render の無料サービスの制限](https://render.com/docs/free#free-web-services)

1. 接続先の DB 名・ブランチ・権限を確認し、本番データのバックアップを権限が制限された保存先に作成する。接続 URL はパスワードマネージャーから環境変数へ渡し、端末履歴に残さない。リポジトリの外で実行する。 `pg_restore --list` で内容を確認し、別の検証用 DB で復元を確認する。 [Neon の移行ツール](https://neon.com/tools#methods)
2. 検証用 DB で先に適用と初期管理者の発行を試す。本番でもバックアップ確認後に同じコマンドを実行し、管理者の DMP ID が有効であることを確認する。仮パスワードは発行端末に一度だけ表示される。既存選手 DB に HN があれば引数を省略できる。
3. 承認されたコミットだけをリリース対象として push し、Render に反映する。設定した DB と有効な管理者を確認してからサーバーが起動する。ヘルスチェックのパスには `/healthz` を指定する。
4. プライベートウィンドウでトップからログインへの誘導と API の 401 を確認する。初期管理者でログインし、パスワード変更、履歴表示、テストユーザー発行、閲覧と編集の差、停止・再開、再発行、ログアウトを確認する。HTTPS の Secure Cookie と再起動後のセッション継続も確かめる。業務機能はまず読み取りを行い、書き込み動作は検証用データで確認する。

バックアップ用コマンドを実行する端末では、`DATABASE_URL` に直接接続 URL を安全に設定してから次を実行する。

```sh
umask 077
PGDATABASE="$DATABASE_URL" pg_dump --format=custom --file=dmp-before-auth.dump
pg_restore --list dmp-before-auth.dump
```

リポジトリから実行するコマンド。数字は確認済みの初期管理者 ID に置き換える。

```sh
node auth-cli.js migrate
node auth-cli.js bootstrap 123456 '既存選手DBにない場合のハンドルネーム'
unset DATABASE_URL
```

管理者が仮パスワードを指定する場合は、対話端末で非表示入力し、標準入力専用モードを使う。このモードは仮パスワードを表示せず、選手 DB の HN と指定 HN が異なる場合は作成を中断する。

```zsh
(
  set +x
  IFS= read -r -s 'dmp_initial_password?仮パスワード（非表示）: ' || exit 1
  printf '\n' >&2
  printf '%s\n' "$dmp_initial_password" |
    node auth-cli.js bootstrap 123456 '指定するハンドルネーム' --password-stdin
)
```

本番の初期管理者を発行する前に `auth-admin-preflight.js` で事前照合を行う。各項目を成功・失敗・未実施で報告し、DBには読み取り専用トランザクションで接続する。TLSはクライアントが検証したサーバー証明書で確認する。Neon Console では本番ブランチを選んで直接接続 URL を取得し、検証済みダンプとデータベース名を照合する。DMP ID は先頭ゼロを含む完全一致で検索し、HN は CLI と同じ前後空白の除去だけを適用する。Unicode 正規化や互換文字の差は判定理由に使い、照合の代用にはしない。

## 復旧と残存リスク

- 管理者の仮パスワード紛失・停止からの復旧は、管理端末の対話端末で対象 DB を確認して `node auth-cli.js recover 123456` を実行する。既存の管理者に仮パスワードを再発行し、有効化と全セッション失効を同じトランザクションで行う。
- 適用が失敗した場合はエラーを調査し、別 DB で手順を確認してから再実行する。アプリ側の問題は認証付きの動作確認済みリリースへ戻すか修正版を配布する。認証導入前のリリースへ戻す場合は旧バージョンの公開経路を閉じてから行う。追加した認証テーブルの削除は通常の切り戻しに不要。DB 復元が必要な場合は別の検証用 DB に復元し、稼働中の更新との差分を確認してから切り替える。
- 既に配信され、利用者が保存したデータは回収できない。サーバーは次のリクエストから権限変更を適用する。許可済みで進行中の旧業務リクエストは完了する場合がある。
- アカウント操作、公式大会結果、DMP参加者の手動予測、デッキ履歴、デッキ名・所属変更・統合、じゃんけん、仮デッキ、デッキメモの更新・取込・アーカイブ、大会リセット、対戦表アーカイブ保存は同じDBトランザクションに成功監査を含める。選手登録、取得時の選手登録、チェックイン予測、デッキ新規登録・別名・画像、のじぎく／スガツールのライブ対戦表取込、対戦表アーカイブの単独削除は別書き込みの監査が残る。DB障害時には再操作前に実データを確認する。画像アップロードは外部ストレージにも書き込む。
- 共有 IP で多数のログインが重なった場合は一時的に制限がかかる。期限後に再試行できる。Render の TLS、プロキシ、Neon 実環境、ライブ外部サイトへの疎通は本番反映時に確認する。

## 変更ファイルと検証結果

| 範囲 | ファイル |
| --- | --- |
| 認証、権限、認証データ | [auth.js](../auth.js)、[auth-policy.js](../auth-policy.js)、[auth-store.js](../auth-store.js)、[017_auth.sql](../migrations/017_auth.sql) |
| 初期管理者と復旧 | [auth-cli.js](../auth-cli.js) |
| ログイン、アカウント、管理画面 | [auth-shell.html](../auth-shell.html)、[auth-ui.js](../auth-ui.js)、[index.html](../index.html)、[style.css](../style.css) |
| 既存 API、取得データ、権限反映 | `server.js`、`deck-memo.js`、`deck-memo-archives.js`、`deck-memo-import.js`、`matching-archives.js`、`memo-sync.js`、`provisional-results.js`、`checkin-participants.js`、`checkin-ui-data.js`、`deck-trends.js`、`event-filters.js` |
| 既存画面の表示制御 | `script.js`、`workspace-ui.js`、`best-four-ui.js`、`event-cards.js`、`rps-ui.js`、`provisional-results-ui.js`、`deck-memo-ui.js`、`matching-archive-ui.js`、`table-deck-drafts-ui.js`、`winrate-ui.js` |
| テスト | [auth-postgres.integration.js](../tests/auth-postgres.integration.js)、`tests/helpers/auth-browser.js`、`tests/helpers/legacy-schema.js`、`tests/fixtures/legacy-schema.sql`、旧 DB 初期化経路を利用していた既存テスト、ブラウザー検証用テスト |

- `node --test --test-concurrency=2 tests/*.test.js tests/*.integration.js` で既存 322 件が成功。専用 DB を必要とする認証統合テストはこの実行でスキップし、隔離 PostgreSQL と Chrome を使った個別実行で成功した。
- 実サーバー試験は業務 API 55 ルートを認可定義と照合し、匿名・無権限を全ルートで確認した。パスワード変更、重複 ID、停止と再発行、権限の即時反映、最終管理者の同時変更、Cookie 属性、DB 接続を作り直した後のセッション継続、CSRF、セッション固定対策、試行制限、静的ファイル、監査の機密除外、マイグレーション再実行を検証した。画面は 320・390・1280 px を確認した。
- 既存のブラウザースイートは 14 件中 13 件が成功。 `workspace-ui.browser.cjs` のスマートフォン幅での参加者行の高さ検査は変更前のコードでも失敗を再現した。
- 初期管理者 CLI の移行・再実行・発行・復旧は別の一時 DB で成功した。本番 Render・Neon の接続設定と稼働中の外部連携は本番反映前後の動作確認に残る。

今回の改訂による追加マイグレーション・環境変数はない。新規導入では引き続き `017_auth.sql` を適用し、初期管理者を作成してから反映する。適用済み環境ではパスワード再発行やデータ変換は不要。

### 改訂の確認

- ログイン画面は中央のカードに変更し、パスワード欄内の目のボタンに読み上げ用ラベルと押下状態を付けた。発行フォームは明示的なボタンから開く。アカウント一覧で最後の有効な管理者の停止ボタンと降格の選択肢を無効にする。
- 監査の検索条件はページ移動時にも維持する。対象者の識別に使う DMP ID は既存履歴から解決し、表示できる詳細項目を許可リストに限定する。業務対象がユーザーでない場合は対象APIを表示する。
- 既存の自動テスト322件が通過した。既存ブラウザースイートは14件中13件が通過し、既知のスマートフォン幅での参加者行の高さ検査が再現した。認証統合テストに8文字／7文字の境界、複数セッションの停止・再発行、再開時の権限保持、監査障害を注入したデッキ履歴のロールバック、監査のHN検索とページングを追加した。

## 当日枠予想の本番反映

1. 本番反映の承認後、本番の接続先を確認し、現行データベースをバックアップする。別のDBに復元し、主要テーブルの件数とデータを照合する。
2. 認証用の `017_auth.sql` が適用済みであることを確認する。現行リリースを稼働させたまま、`psql -X -v ON_ERROR_STOP=1 -f migrations/018_walk_in_predictions.sql` で追加マイグレーションを適用する。接続には既存の安全な設定を使用する。追加した4テーブルと2インデックス、および既存テーブルの件数・データを確認する。
3. Renderの自動デプロイを無効にした状態で、承認された変更ファイルをコミット・pushする。対象リビジョンを指定して手動でデプロイする。新規環境変数は不要。起動と `/healthz` を確認する。
4. 管理者でログインし、当日枠予想の画面を確認する。実際の大会を使った保存・確定・結果確認は対象大会と操作範囲の承認後に行う。一般ユーザーには必要な閲覧・編集権限を明示付与する。結果の全員確認には大会結果の編集権限も必要。
5. アプリを切り戻す場合は、Renderで前の正常なリリースを再デプロイする。当日枠予想の追加テーブルは保持できる。再反映時は、旧リリース稼働中に取得された結果を確認してから確定操作を再開する。

既存の大会結果取得経路からは独立した実参加者総数を確認できないため、現在は結果編集者が取得済みの一覧を確認して精度を確定する。再取得・訂正時には完全性の確認をやり直す。取得失敗時は未完了とし、大会詳細の取得段階で年を特定できない場合は、同じ店舗ID・大会ID・開催回の検証を再取得まで未完了扱いにする。予想の確定・再確定を止める根拠は、このアプリで取得を記録した公式結果またはDBに保存された大会結果。アプリ外で閲覧された結果までは検知できない。

候補抽出は保存済みの公式結果を使用する。既存データで大会シリーズを一意に識別できないため、同一シリーズでの絞り込みは無効。全店舗または同一店舗で抽出できる。
