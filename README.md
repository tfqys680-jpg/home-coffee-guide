# はじめてのおうちコーヒー

家でコーヒーを淹れ始めた人向けの実用ガイド。記事は ChatGPT（下書き）× Claude（審査・推敲）の自動パイプラインで作成し、検証を通れば自動で公開する。

公開URL: https://tfqys680-jpg.github.io/home-coffee-guide/

## 構成

| 場所 | 内容 |
| --- | --- |
| `site.json` | サイト名・URL・説明・カテゴリなどの設定（独自ドメインに移るときは `base_url` を変更） |
| `content/articles/*.json` | 記事の中身（ここが正。HTMLはここから生成） |
| `tools/site/build.py` | 記事JSONからトップ・記事・sitemap などを生成（GA4 計測用の data 属性も出す） |
| `tools/site/check.py` | 生成後のサイトの検証（リンク切れ・重複タイトル・構造化データ・禁止表現・計測属性） |
| `js/main.js` | メニュー、図解動画の自動再生、GA4 の計測（coffee_v2）。テストは `tools/site/tests/test_main_js.js`（Node） |
| `tools/auto-publish/` | 自動記事パイプライン（プロンプト・設定・テスト） |
| `tools/quality/` | 記事の品質ゲート（`article_quality.py`）と、その見本原稿・テスト |
| `tools/media/` | 記事ごとのアイキャッチ・SNS共有用の画像・図解動画を作る（`make_media.py`。Pillow・ffmpeg・日本語フォントが必要）と、その決まり（`media_spec.py`） |
| `images/articles/<slug>/` | 記事のアイキャッチ（`eyecatch.webp`）・SNS共有用（`og.jpg`）・図解動画（`explainer.mp4`）と、運営者の確認メモの写真 |
| `evals/home-coffee-guide.md` | 「完成」の合格条件と判定記録 |
| `.claude/skills/coffee-competitor-check/` | 公開記事を検索上位3件と比べる Claude Code 用スキル（結果は `docs/competitor/`） |
| `images/ogp.png` `images/logo.png` | SNS共有用の画像とロゴ（`python3 tools/site/make_images.py` で作り直せる） |
| `docs/auto-queue.csv` | 記事テーマのキュー（状態「待機」が対象） |
| `docs/run-log.md` | 自動実行のログ |
| `.github/workflows/` | CI、Pages への公開、自動記事（火・金 06:17 JST） |
| `tools/site/collect_public.sh` `check_public.py` | 公開するファイルを集める（deploy.yml が使う）／集めたものだけでリンク切れがないかの確認 |

## 自動記事の流れ

1. `docs/auto-queue.csv` から「待機」のテーマを1件選ぶ。空なら ChatGPT が提案し、Claude が選別して補充する。
2. ChatGPT が記事原稿（JSON）を作る。
3. 原稿の出典URLを実際に取得し、本文を Claude に渡して照合・推敲する（最大2回）。あわせて Claude が、検索上位の記事が扱う論点を5〜8個挙げて記事が扱っているかを点検し、上位にない独自の要素を確かめる。
4. 品質ゲート（`tools/quality/article_quality.py`）で判定する。不合格なら指摘を Claude に渡して1回だけ推敲し直し、もう一度判定する。修復応答自身のPASSでは公開せず、通常審査の残り枠で修正版を独立に再審査する。通常審査の上限は初回と再審査を合わせて2回、品質修復は1回のまま。再審査の枠が残っていない場合や、独立した再審査でPASSにならない場合は保留する。
5. 機械検証（禁止表現、出典2件以上、構成、文字数、関連記事・本文リンクの実在）。
6. 記事JSONを保存し、`visual` からアイキャッチ・SNS共有用の画像・図解動画を作って（`tools/media/make_media.py`）サイトを再生成し、PRを作成。`tools/verify.sh` が通り、YMYL区分が「低」「中」なら自動マージして Pages に公開する。

自動公開しないもの:

- Claude の審査が PASS でない、品質ゲート・競合の点検・機械検証に落ちた記事 → 公開せずキューを「保留」にし、Issue で通知
- YMYL「高」（妊娠・持病・服薬など医療判断に踏み込む内容）→ PRを開いたまま Issue で確認依頼。マージするまで次の自動実行は止まる
- 検証の失敗 → マージせず Issue で通知
- キューが空で補充もできなかったとき、push・PR作成・マージなどで途中で止まったとき → Issue で通知

記事には生成AIで作成したこと、人による試飲・テストをしていないことを明記する。特定商品の推奨、試した体験、健康効果の断定は書かない。商品へは、記事の選び方の条件で各ショップを検索するリンク（`shopping`）で案内し、アフィリエイトIDは `site.json` で設定する。

## 滞在時間と商品ページへの移動（見た目と導線のルール）

「滞在時間が短く、アフィリエイトリンクへ移らない」状態を起こさないため、全記事に次を付ける。ない記事は品質ゲートと `check.py` で落ちる（合格条件 F）。

- **アイキャッチ**（記事の先頭・トップやカテゴリのサムネイル・SNS共有用の画像）: 記事JSONの `visual.catch`（1〜3行の見出し）・`visual.motif`（器具のイラスト）・図解の形から自動で作る。下端の焙煎色の帯がサイトの目印。
- **図解**: `visual.diagram`（段階 `scale`・手順 `steps`・比較 `compare`、3〜6項目）。結論のすぐ後に出る。項目ごとに `cite` で出典番号を付け、出典で確かめた事実だけを描く。
- **図解動画**: 同じ図解を項目ごとに見せる無音の動画（約15〜30秒）。最初のH2の後に置き、文字版を必ず付ける。画面に入ると音なしで一度だけ再生する（動きを減らす設定・データ節約時は再生しない）。
- **商品の検索リンク**: `shopping`（2〜4件。探す道具の種類・検索語・記事の条件に合う理由）。記事の中ほどと末尾に「Amazonで探す」「楽天市場で探す」を出す。商品名・順位・「おすすめ」・使った感想は書かない。
- **次に読む**: 記事末とトップ・カテゴリの記事一覧をサムネイル付きにする。
- **条件に合う商品の例**（任意の `products`）: 検索リンクの上に、記事の条件に合う具体的な商品を1〜4件出す。メーカー公式ページで確かめた仕様（`facts`）・合う理由（`fit`）・出典（`source`）・確認日（`checked`）・ショップで探す商品名（`query`）を書く。順位・価格・「おすすめ」・使った感想は書かない（品質ゲートが落とす）。自動記事では入れず、公式ページを確かめて手で追加する。仕様が変わることがあるため、確認日から半年をめどに見直す。

```json
"visual": {"catch": ["挽き目は", "器具で選ぶ"], "motif": "mill",
  "diagram": {"type": "scale", "title": "粗挽きから極細挽きまで", "caption": "…",
    "items": [{"label": "粗挽き", "detail": "ザラメ糖ほどの粒", "note": "パーコレーター", "cite": [1]}]}},
"shopping": [{"label": "挽き目を段階的に調整できるコーヒーミル", "query": "コーヒーミル 挽き目 調整", "reason": "…[1]…"}],
"products": [{"name": "コーヒーミル・セラミックスリム", "maker": "HARIO", "model": "MSS-1TB",
  "facts": ["セラミック製の臼の手挽きミル", "…"], "fit": "器具ごとに挽き目を切り替えたい人向けの手挽きの例です。",
  "query": "HARIO コーヒーミル セラミックスリム MSS-1TB", "checked": "2026-11-28",
  "source": {"title": "HARIO：コーヒーミル・セラミックスリム", "url": "https://www.hario.com/product/coffee/grinder/MSS.html"}}]
```

手で記事を直したら `python3 tools/media/make_media.py <slug>`（変わった記事だけなら `--stale`）を実行してから `python3 tools/site/build.py`。

### 収益と計測の設定（運営者が行う）

| `site.json` | 値 | 効果 |
| --- | --- | --- |
| `affiliate.amazon_tag` | Amazonアソシエイトのトラッキング ID（例: `xxxx-22`） | 「Amazonで探す」がアフィリエイトリンクになり、記事に PR 表記、免責ページにアソシエイトの表記が出る |
| `affiliate.rakuten_affiliate_id` | 楽天アフィリエイト ID | 「楽天市場で探す」がアフィリエイトリンクになる |
| `ga_id` | GA4 の測定 ID（`G-` で始まる） | 滞在時間（エンゲージメント時間）と、記事・商品リンク・動画のイベント（下の「GA4 の計測（coffee_v2）」）を記録 |

ID を入れたら `python3 tools/site/build.py` → `bash tools/verify.sh` → PR。空のうちはボタンが通常の検索結果を開くだけで、収益は発生しない。

### GA4 の計測（coffee_v2）

GA4 で分かるのは「記事を見た → 動画を再生した → 商品の検索リンクへ移った」までのサイト内の行動。注文・発送・確定報酬は Amazon・楽天のレポートを正とし、GA4 のクリックを購入・成約と呼ばない（`purchase` や売上の `value` は送らない）。

**計測用の ID（記事JSON・任意）**: `products[].id` と `shopping[].id`（半角英小文字・数字・ハイフン、2〜48字、記事内で重複なし）。表示名を変えたり並べ替えたりしても集計が続くよう、公開中の記事には付けておく。同じ商品は別の記事でも同じ id にする（id が同じで商品名・メーカーが違うと build が止まる）。id のない項目（自動記事など）は検索語から `q-xxxxxxxxxx` を作るため、検索語を変えると別の項目として数えられる。本文・出典・商品の説明は計測のために変えない。

**HTML の属性（build.py が出力）**: 記事 `data-article-id`、商品リンク `data-content-item-id`（`product:<id>` / `search:<id>`）・`data-item-type`（`product` / `category_search`）・`data-slot`（`middle` / `end`）・`data-link-id`（`<slot>:<content_item_id>:<shop>`）。既存の `data-shop`・`data-item`・`data-placement`（`product`＝中ほどの商品例、`middle`＝中ほどの種類検索、`end`＝末尾）とリンクの URL・`rel`・`target` は変えていない。動画は計測対象 `data-analytics-video`（`<slug>:explainer`、`hand-drip-taste-adjustment:brew-demo`）と自動再生 `data-play-in-view` を分け、手動専用の動画も数える。動画の下に補助の「動画を再生」ボタンを置く（標準コントロールも残す）。

| イベント | 送る条件（重複の抑え方） | 主なパラメータ |
| --- | --- | --- |
| `article_view` | 記事ページの読み込みごとに1回 | `article_id` |
| `affiliate_impression` | リンクの50%以上が前面タブで連続1秒見えたとき。link_id ごとにページ内1回。1秒より前に押されたら、クリックの直前に `impression_reason=interaction` で送る | リンク共通、`video_state`（露出時に固定）、`impression_reason`（`viewport` / `interaction`） |
| `affiliate_click` | リンクの操作ごと（左クリック・タップ・Enter・中クリック） | 既存の `shop`・`item`・`placement`・`link_url` ＋リンク共通、`video_state`（クリック時点） |
| `affiliate_first_click` | link_id ごとにページ内の最初のクリックだけ | リンク共通、`video_state`・`impression_reason`（露出時に固定した値） |
| `article_affiliate_click` | 記事内で最初の商品リンクのクリックだけ | `article_id` |
| `video_start` | 最初に実際に再生が始まったとき（`playing`）。video_id ごとにページ内1回 | `video_id`、`play_origin`、`video_title`、`video_provider=html5` |
| `video_manual_start` | 補助の再生ボタンからの再生が始まったのを初めて確かめたとき（自動再生の後も含む）。video_id ごとに1回 | `video_id`、`play_origin` |
| `video_engaged` | 前面タブ・動画の60%以上が見えている・再生中に進んだ時間が動画の長さの50%に初めて届いたとき。1回 | `video_id`、`play_origin`、`manual_engaged`（`yes` / `no`） |
| `video_manual_engaged` | 補助ボタンで始めた再生中の実視聴だけで動画尺の50%に初めて届いたとき。自動再生分は足さず、video_id ごとに1回 | `video_id`、`play_origin`、`manual_engaged=yes` |
| `video_complete` | `video_start` 済みの動画の最初の `ended` だけ | `video_id`、`play_origin`、`manual_engaged`、`watched_percent` |

- リンク共通＝`article_id`・`shop`・`item`・`content_item_id`・`item_type`・`placement`・`slot`・`link_id`。全イベントに `measurement_version=coffee_v2` と `article_id` を付ける（これがないイベントは移行前の legacy として分ける。過去分を推測で補わない）。
- `play_origin`: `auto`（画面に入ったときの自動再生）・`manual`（補助の再生ボタン）・`unknown`（契機を確かめられない再生）。最初の契機を固定し、後から書き換えない。自動再生の後にボタンで再生したら `play_origin=auto` のまま `video_manual_start` を送る。
- `video_state`: `none`（まだどの動画も再生していない）・`auto_started`・`auto_engaged`・`manual_started`・`manual_engaged`・`unknown`。動画が複数あるときは関与の強いほう（manual_engaged ＞ manual_started ＞ auto_engaged ＞ auto_started ＞ unknown ＞ none）。`none` には「リンク露出の時点ではまだ再生していない」閲覧も入る。
- `manual_started` は補助ボタンでの再生開始を確認しただけの状態。`manual_engaged` は、その方法で実際に再生した時間だけで動画尺の50%に達した状態。自動再生が先に50%へ達しても手動達成は別イベントで記録する。`video_engaged` と `video_complete` の `manual_engaged` は各イベントの時点で固定し、後から更新しない。停止後に標準コントロールで再開した分は手動視聴には足さない。
- 実視聴時間には、停止・バッファ・非表示タブ・画面外（60%未満）の時間とシークの跳びを足さない。`ended` は終端に達したという意味で、シークで飛んでも起きる（`watched_percent` で区別する）。一時停止→再開、バッファからの復帰、再視聴では `video_start`・`video_complete` を増やさない。
- 戻る・再読み込み・別タブは新しいページ閲覧。BFCache から戻ったとき（`pageshow` の `persisted`）はリスナーを付け直さず、ページ閲覧ごとの状態だけ新しくして `article_view` を送る。ページをまたぐ重複の抑制に localStorage・Cookie は使わない。永続的な追跡IDや個人情報は送らない（`page_instance_id`・`play_id` は今回は入れていない）。
- 計測は送信の失敗・gtag がない・広告ブロックでもリンクの移動や動画の操作を止めない（`preventDefault` や待ち時間を入れない）。

**unknown が残る操作・計測の保証外**

- 動画の標準コントロール（再生ボタン・キーボード・iPhone のネイティブ再生）での再生は、音量・シーク・停止との区別ができないため `unknown`（自動再生の後なら手動の再生として数えない）。手動の再生率は、補助ボタンで確かめられた分だけの下限。
- 右クリックメニューの「新しいタブで開く」、長押しメニューからのリンクの開き方、main.js の読み込み前の操作は数えない。
- IntersectionObserver がないブラウザーでは自動再生と `viewport` の露出を送らない（クリック時の `interaction` の露出・クリック・手動再生は送る）。動きを減らす設定・データ節約時も自動再生しない。
- 広告ブロック・Cookie の拒否・gtag の読み込み失敗で送られないイベントがある。全訪問の完全な計測ではない。
- `affiliate_impression` はこのサイト独自の「リンク接触」の定義で、広告の公式なビューアビリティ基準ではない。

**確認したこと（ローカル）**: `node tools/site/tests/test_main_js.js`（gtag をスタブして main.js を実行し、イベントの中身と回数を確かめる。依存パッケージなし。verify.sh でも実行）と `tools/site/tests/test_build.py`。実機（iPhone Safari など）と GA4 での受信は別に確かめる。

**GA4 の設定（運営者が行う。コードからは変更しない）**

1. 管理 → データストリームで、ウェブストリームの測定 ID が `site.json` の `ga_id` と同じこと、サイトURL・タイムゾーン・内部／開発トラフィックのフィルタ・拡張計測の設定を確かめて記録する（プロパティ ID は測定 ID と別。推測しない）。
2. 管理 → データの表示 → カスタム定義 → カスタムディメンションを作る（範囲はすべて「イベント」、編集者以上の権限が必要）: 記事ID `article_id`／ショップ `shop`／既存項目名 `item`／商品・検索条件ID `content_item_id`／リンク種別 `item_type`／既存掲載区分 `placement`／掲載位置 `slot`／リンクID `link_id`／動画ID `video_id`／初回再生契機 `play_origin`／露出時動画状態 `video_state`／手動関与 `manual_engaged`／露出契機 `impression_reason`／計測版 `measurement_version`。`video_title`・`video_provider` は標準のディメンションを使う。`link_url` の全文は登録しない。`watched_percent` は最初はデバッグ用（平均を常に見るならイベント範囲のカスタム指標を別に登録）。登録前のイベントにはさかのぼって値が付かない。
3. Tag Assistant で自分の端末だけデバッグを有効にし、DebugView でイベント名・パラメータ・順序・重複を確かめる（ネットワークで送れたことだけでは受信の合格にしない。`debug_mode` を本番の全員に付けない）。通常モードでもリアルタイムで確かめ、24〜48時間後に探索でカスタムの値を確かめる。
4. 探索のデータ保持期間を確かめる（月ごとの比較に足りなければ14か月を検討。変えるかは運営者が決める）。`affiliate_click` をキーイベントにしている場合も「外部リンクへの移動」として扱い、購入・成約率と呼ばない。拡張計測の動画（YouTube 用）と外部リンクのクリックはこの計測の代わりにならず、独自の `affiliate_click` と合算しない。
5. 集計の例: 記事リンク移動率＝`article_affiliate_click ÷ article_view`、商品・位置別のCTR＝`affiliate_first_click ÷ affiliate_impression`（article_id＋content_item_id＋shop、slot＋item_type で分ける）、リンク露出率＝`affiliate_impression ÷ article_view`、動画開始率＝`video_start ÷ article_view`、動画別の手動再生率（下限）＝`video_manual_start ÷ article_view`、手動開始から半分以上の実視聴に達した割合＝`video_manual_engaged ÷ video_manual_start`（同じ動画・ページ閲覧単位）、動画終端到達率＝`video_complete ÷ video_start`、動画関与率＝`video_engaged ÷ video_start`。期間・記事・計測版をそろえ、分母0は「算出不可」。CTR が100%を超えたら丸めずに計測の不整合として調べる。探索の表は CSV に出して割り算する。動画と購入の因果は結論しない。
6. Amazon・楽天の報酬は、共通の識別子と集計の単位が対応する範囲だけ突き合わせる。今の Amazon のリンクは共通のトラッキング ID なので記事別の売上は確定できない（未発行の ID をリンクに付けたり既存の ID を推測で変えたりしない）。GA4 の `content_item_id`（案内した商品の例・検索条件）と、実際に買われた商品は別物として扱う。

## 記事の品質ゲート

過去の失敗「内容が薄く、どの記事も似通う」を機械的に落とす。AIの判断は使わず、同じ原稿なら毎回同じ結果になる。判定の前に NFKC 正規化し、ゼロ幅スペースなどの見えない文字は不合格にする。

- 形式（`format`）を「手順・比較・トラブル解決・基礎知識」から選び、形式ごとの必須ブロックを入れる（手順＝8字以上の手順を4つ以上、比較＝3列以上の比較表、トラブル解決＝「原因」の列がある表、基礎知識＝冒頭に1文の定義）。全記事に、中身のある3行以上の早見表か比較表を1つ以上入れる（空欄・ダッシュ・「人による」だけの表は不可）
- 主キーワードをタイトル前半・説明文・冒頭に、補助キーワードを本文に入れる。詰め込みすぎ（1,000字あたり30回超など）も不合格
- 出典で裏付けた記述が4か所以上・出典2種以上。数値も出典も具体的な手順もないH2は半数まで
- 単位つきの数値と比率（g・ml・℃・分・回・1:15 など）には出典番号 [n] を付ける。チェックリストも同じ。タイトル・説明文・見出しに書く数値は、本文で出典を付けたものに限る
- 同じ文の繰り返しなし。決まり文句（「いかがでしたか」「様々な」「ぜひ」など）は1,000字あたり2回まで、あいまいな言い回し（「人によって」「少しずつ」など）は3回まで
- `visual`（アイキャッチの見出し・器具・3〜6項目の図解。項目ごとの出典番号）と `shopping`（2〜4件。推奨・順位づけの言葉や出典のない数値なし）がある
- 既存記事との本文の類似度（文字3-gram）0.30未満。同じ文の使い回しは2文まで、言い換えに近い文は2割未満、数値の組み合わせの重なりは0.5未満、同じかほぼ同じH2は1つまで
- 150字未満の薄いH2を2つ以上作らない。公開済み記事は文字数・H2の数・FAQの数も確かめる

`python3 tools/quality/article_quality.py --all` で公開中の全記事を判定できる（verify.sh でも実行）。

記事JSONには `format` と `category`（`site.json` の `categories` の slug）を入れる。カテゴリに記事が1本以上あると `category/<slug>/` のページができ、パンくずは「ホーム › カテゴリ › 記事」になる。本文で別の記事に触れるときは `[[slug|リンク文]]` と書くとリンクになる。

## 初期設定（運営者が行う）

リポジトリの Settings → Secrets and variables → Actions に登録する。

| 種類 | 名前 | 値 |
| --- | --- | --- |
| Secret | `OPENAI_API_KEY` | OpenAI の API キー |
| Secret | `ANTHROPIC_API_KEY` | Anthropic の API キー |
| Variable | `OPENAI_MODEL` | 使う ChatGPT のモデル名 |
| Variable | `ANTHROPIC_MODEL` | 使う Claude のモデル名 |
| Variable | `AUTO_PUBLISH_ENABLED` | `true`（これ以外で停止） |

Settings → Actions → General → Workflow permissions で「Read and write permissions」と「Allow GitHub Actions to create and approve pull requests」を有効にする。Settings → Pages の Source は「GitHub Actions」。

## 運用

- 手動で1本作る: Actions → auto-publish → Run workflow
- 停止: Variable `AUTO_PUBLISH_ENABLED` を `false`
- テーマの追加・並べ替え・除外: `docs/auto-queue.csv` を編集
- 記事の修正: `content/articles/<slug>.json` を直して `python3 tools/site/build.py` を実行し、PRで反映
- Search Console: プロパティは「URLプレフィックス」で `https://tfqys680-jpg.github.io/home-coffee-guide/` を登録し、確認方法「HTMLタグ」の `content="..."` の値を `site.json` の `gsc_verification` に入れて build → PR。所有権の確認後に `sitemap.xml` を送信する
- 運営者の紹介: `site.json` の `operator_profile` に段落を配列で入れると、運営者情報ページに「運営者について」が出る（空なら出ない）

### 運営者の確認メモ・写真

運営者本人が実際に淹れて確かめたことは、記事JSONの `operator` にだけ書く。生成AIの本文には体験の表現を入れない方針は変わらない。AIが代わりに書いたり、運営者が試していない内容を書いたりしない。

```json
"operator": {
  "checked": "2026-12-01",
  "notes": ["粉12g・湯180mlで淹れ、2投目を細く注ぐと落ちる速さが安定した。"],
  "photos": [{"src": "images/articles/<slug>/drip.jpg", "alt": "ドリッパーに湯を注いでいるところ", "width": 1200, "height": 800, "caption": "自宅で淹れたときの様子"}]
}
```

- 記事に「運営者の確認メモ」の枠が出て、AIの注記は「確認メモ以外の本文は人が試していない」に変わる
- `checked` が最終更新日・構造化データ・sitemap の更新日に反映され、写真は構造化データの `image` に入る
- `tools/site/check.py` は写真ファイルの有無と alt を確認する。メモの中では体験の表現（「私が」「実際に飲んで」など）を許すが、健康効果の断定などは本文と同じく禁止
- 写真は横1200px程度のJPEGに縮めてから置く（`width`/`height` は実際の大きさ）
- 記事の取り下げ: 該当の記事JSONを削除して build を実行（ページも消える）
- 保留になった原稿: `docs/last-rejected.json`

## ローカルでの確認

```
bash tools/verify.sh
```

Python 3・Pillow・ffmpeg・日本語フォント（fonts-noto-cjk）と、JS のテスト用に Node 18 以上が必要。
