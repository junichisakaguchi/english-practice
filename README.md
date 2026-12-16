# 瞬間英作文

GitHub Pages で配信する個人用学習アプリ。Supabase Auth のメール・パスワード認証と PostgreSQL を使用します。FSRS は ts-fsrs 5.2.3（保持率90%、fuzz 無効）を使います。教材、回答、カード、再開位置、設定を同期します。

## 公開前の準備

1. **今使っている iPhone で** [現行アプリ](https://junichisakaguchi.github.io/english-practice/) の「設定 → 全データをバックアップ」を実行し、ファイルを安全な場所に保存してください。Safari のサイトデータを消さないでください。
2. [Supabase Dashboard](https://supabase.com/dashboard) で専用の新規プロジェクトを選択または作成します。作成する場合は組織、プロジェクト名、近いリージョン、強力な DB パスワードを設定します。料金や契約の確認画面では条件を確認してから進めてください。DB パスワードはパスワードマネージャーに保存してください。
3. Authentication の Sign In / Providers（User Signups）で **Allow new users to sign up** と匿名ログインをオフにし、Email のみを有効にして保存します。URL Configuration の Site URL を https://junichisakaguchi.github.io/english-practice/ にします。OAuth は不要です。[認証設定の公式ガイド](https://supabase.com/docs/guides/auth/general-configuration)
4. Authentication → Users → Add user → Create new user で自分のメールと固有のパスワードを入力し、自分のアドレスを確認のうえ Auto Confirm User を有効にします。作成されたユーザーの **UID** をコピーします。
5. SQL Editor → New query で [初期マイグレーション](supabase/migrations/202612160001_practice.sql) と[権限設定](supabase/migrations/20261216020336_harden_practice.sql)をこの順に一度だけ実行します。次に下記のプレースホルダーを UID に置き換え、別のクエリとして実行します。CLI で同じマイグレーションを適用した場合は SQL 全文の再実行は不要です。

```sql
insert into public.user_settings(user_id)
values ('ここを自分のUIDに置き換える'::uuid)
on conflict do nothing;
```

6. Dashboard の Connect または Project Settings → API Keys で Project URL と **Publishable key** を取得し、公開前にこのブランチの [config.js](config.js) の空文字を埋めます。両方とも公開されます。DB パスワード、ログイン情報、secret key、service_role、アクセストークンは書き込まないでください。[キーの種類](https://supabase.com/docs/guides/api/api-keys)
7. Data API で public スキーマが有効であることを確認します。ローカルで下記の起動確認を行い、その後 PR を main にマージします。Pages の公開元は main のルートです。設定が空だと新しいアプリでは学習できません。DB の確認テストで本番用アカウントにサンプルを登録しないでください。

## 初回移行と端末切り替え

- 先に元の iPhone と同じブラウザ・同じ公開 URL でログインします。別端末ではまだ教材登録や設定変更をしないでください。localhost からは Pages の保存内容を参照できません。
- 「設定 → 端末データの移行」でメール、教材・単元・問題・回答・カード・途中状態・設定の件数を確認します。「移行前にバックアップ」で保存してから「このアカウントに移行」を押します。旧キー english-practice-v1 は変更しません。
- 「移行・復元を照合済み」と件数、「同期済み」の両方を確認します。送信前後の全内容をキー順を揃えて比較します。旧形式の ID がない問題は従来の「単元|日本語」を使います。ID がない履歴は単元名と日本語が一意の場合だけ紐付けます。曖昧な履歴や一覧から外れた問題のカードも保持します。
- 移行とバックアップ復元は初期状態（revision = 0）のみです。通信再試行では同じ操作 ID を使います。既存サーバー履歴への追加マージや上書き復元は行いません。別端末で先に変更した場合はデータを消さず、バックアップを確保して状況を確認してください。
- PC でも同じアカウントでログインし、記録と再開位置を確認します。切り替え前に学習画面の「終了」からホームに戻り「同期済み」を確認します。起動時、復帰時、オンライン復旧時、約15秒ごと、または「設定 → 今すぐ同期」で取得します。
- 初回ログインと初回取得には通信が必要です。以降はセッション有効中、IndexedDB のキャッシュと送信待ちキューを利用できます。サービスワーカーは公開 UI のみをキャッシュします。端末容量不足やセッション失効時はバックアップを確保し、サイトデータを消さないでください。旧保存データと競合時の退避データはログアウト後も端末に残ります。専用端末で使い、同じ GitHub Pages オリジンには信頼できるコードだけを配置してください。

## 教材と同期

「設定 → 教材・問題を管理」で教材名を入力して従来の JSON 配列を読み込みます。各行の unit、ja、en は文字列で、id は従来と同じ安定した値を推奨します。個人内で問題 ID は教材をまたいで一意です。同じ教材・同じ ID は更新し、未掲載の問題は残します。別教材との衝突は拒否します。新規問題は UUID を発行し、編集でも維持します。ホームで教材を絞り込めます。期限復習は全教材が対象です。

- materials → units → questions が教材の構成です。review_logs は回答 UUID 別の追記専用履歴、fsrs_cards は問題ごとの現状、study_sessions は再開順と位置、user_settings は利用許可・設定・リビジョン、sync_receipts は再送判定を担います。
- [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) で本人の SELECT に限定し、匿名ロールに権限を与えません。書き込みは practice_commit のみです。JWT の auth.uid() で利用者を特定し、本人の設定行をロックします。操作 ID を確認後、期待リビジョンが一致するときだけ履歴・カード・設定・再開状態を一括コミットします。未許可の UID は設定行を自分で作成できません。
- 競合検出はアカウント単位です。別問題や設定変更でも発生します。先に確定した回答を採用し、後続のキューは停止します。「設定 → 全データをバックアップ」で保存後、「端末版を退避しサーバー版を使用」を選びます。未同期の回答は自動統合されません。必要に応じて未反映の問題を練習し直してください。
- 変更がない場合はリビジョンのみを返します。他端末更新の取得と移行は全件単位で、履歴が非常に大きい場合は転送量やタイムアウトに注意してください。

## ローカル実行とテスト

Node.js 22 以上と Python 3 を使用します。vendor.js は配信用に同梱しています。

```sh
npm ci
npx playwright install chromium
npm run build
npm test
python3 -m http.server 8080 --bind 127.0.0.1
```

http://127.0.0.1:8080/ を開きます。依存更新後は vendor.js と THIRD_PARTY_NOTICES.txt を更新し、静的ファイル更新時は sw.js のキャッシュ版を上げます。

テストは外部プロジェクトを使いません。PGlite にテスト用 Auth ロールと auth.uid() を用意し、実際の SQL を検証します。Playwright では認証と HTTP 境界を模擬し、同じ DB に接続します。実環境では別途、一般登録の無効化、本人ログイン、未許可ユーザーの拒否、iPhone Safari での音声・オフライン復帰を確認してください。実教材やバックアップをリポジトリ内に置かないでください。
