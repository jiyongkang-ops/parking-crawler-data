# parking-crawler-data

駐車場主要7社（タイムズ・三井のリパーク・ザ・パーク・名鉄協商・NPC・ナビパーク・エコロパーク）の
公開料金情報を、節度をもって定期収集するクローラと、その収集データ。**全国 約46,500物件**。

- 収集は GitHub Actions。**NPC・三井のリパークは1時間おき**（満空が取れる2社。1周25時間で
  同じ物件を見る時刻が1時間ずつずれ、約25日で24時間・7回の観測で7曜日を通る）、
  **他社は1日2〜3回**。同一物件の再訪間隔は概ね**1〜3日**
  （リパーク約1日・タイムズ約10日・エコロ約2日で全国1巡、ザ・パーク/ナビパーク/名鉄協商はほぼ毎回全件）。
  エコロの一覧は先方のサイトマップ（約3,945件）から作る（2026-10-18。それまではエリアページの1ページ目＝各10件だけで1,032件だった）。
  タイムズは1日3回・1回90分（約900件）。Advisor の優先物件（約620件）はおおむね1日1回取り直す（2026-10-17。それまでは1回45分・約16日で1巡で、優先物件は番号の書き方の違いで1件も効いていなかった）。
- 満空（空車/混雑/満車）は NPC・三井のリパークから取得し、`data/vacancy-YYYY-MM.jsonl` に
  巡回のたび追記する（料金の変動とは無関係に毎回残す）。名前・座標は `data/vacancy-lots.jsonl`
  （追記型・同じ物件は最後の行が最新）。NPCは `crawl-npc.yml` が1回の実行で27分おきに11回採る
  （`VACANCY_ONLY=1` で料金は書かない。定時実行の遅れで時間帯に穴が空くのを埋めるため）。
- 物件一覧（sitemap / ids）の鮮度は、となりに置く **`<file>.fetched`（取得日時）** だけで測る（`src/cache-age.js`）。
  mtime は checkout が毎回「今」にし、git の最終コミット時刻も**浅いクローン（fetch-depth:1）では常に「今」**を返すため、
  どちらでも一度も更新されず、7月の一覧のまま2か月止まっていた。作り直しは1回の実行で2件まで（`LIST_REFRESH_MAX`）。
- 作り直した一覧が前の一覧の9割未満かつ10件以上減ったら、作り直しの失敗とみなして前の一覧で回す（`src/list-guard.js`。リパーク以外の
  全社とパークネット・GSパーク）。ファイルと取得日も前に戻すので次の回にまた作り直し、health は ok:false・`stale-list` で知らせる。
  相手先が本当に物件を減らしたと確かめたら、`LIST_SHRINK_OK=<op>`（カンマ区切り）を付けて1回回すと新しい一覧を使う。
  GitHub Actions では、リポジトリの変数（Settings → Secrets and variables → Actions → Variables）に `LIST_SHRINK_OK` を入れる
  （巡回の各ワークフローが env に渡す）。入れているあいだはその社の守りが効かないので、その社の巡回が1回回ったら変数を消す。
- 相手先の告知のページ（HTTP 200 でも）は巡回の途中で見分けて、その社のその回を止める（行を書かず、相手先の不調と同じ取り直しの印を付ける。
  1回目は時刻を進めず次の回に取り直し、2回目は時刻だけ進める）。題名の「メンテナンス中」などのほか、違う物件のページが5件続けて
  同じ名前・同じ中身、料金の読めた割合がふだんの半分未満でも止める（`src/maintenance.js` の `makeNoticeGuard`。取り直しの印が付いた物件は数えない）。
  health の kind は、告知の言葉を見たか中身がとても短いときは `maintenance`、そうでなければ `parse`（ページの作りの変更の見込みもある）。
  料金の読めない物件の行は、止めなかったときだけ各回の終わりにまとめて書く。
- 転送は1回ずつたどり、そのたびに転送先の robots.txt（ホストとパス）を確かめ、いつもの間隔をあける（`src/polite-fetch.js`）。
  別の origin の転送先の robots.txt で断られた・届かないときは、その物件1件の見送りにする（その社の回は止めない）。
  別のホストへ移った物件は health の `movedTo` にホストごとの件数が出る。
- 三井のリパークの一覧は sitemap ＋ 公式の地図検索のマーカー（`src/repark-map.js`・`data/repark-map-ids.txt`）。sitemap は
  lastmod が 2025-06-18 で止まっていて、それより後に開いた物件が載っていないため。地図は全国を約100の長方形に分けて週1回だけ聞く
  （`REPARK_MAP_MAX_REQUESTS`。0 で使わない）。sitemap の lastmod の最新が90日より古いと health の reason に残し、
  地図でも補えていなければ ok:false にする。地図の一覧の4列目は「地図に出なくなった日」（出ているあいだは空）なので、
  作り直しても行が変わるのは物件が消えた・戻ったときだけ。分析リポジトリ（parking-price-crawler）は、リパークの今の一覧を
  sitemap ＋ この一覧で作る（`analyzer/lib/repark-list.mjs`）。sitemap だけで作ると、地図で見つけた物件が「閉鎖」に一斉に出る。
- `dashboard.html` と統一CSVは `publish.yml` で1日1回作る（毎時コミットすると派生物だけで月75MB太る）。
- ローリング巡回は `ROLLING_BUDGET_MIN`（既定45分。毎時の `crawl.yml` は50分、タイムズの `crawl-times.yml` は90分）で切り上げ、状態を50件ごとに保存する。
  毎時の `crawl.yml` は `ROLLING_END_BY_MIN=2` で、取得を次の時の02分までに終える（遅く始まった回だけ予算が縮む。`src/run-budget.js`）。
  途中で殺されても、そこまでの観測と巡回状態は `if: always()` のコミットで残る。
- 料金は**原文のまま保存**（正規化しない）。変更履歴は**追記型**で全件保持。
- 節度ある収集5原則: 公開ページのみ / 低頻度 / 直列・待機つき / robots尊重 / 目的限定。
- **名乗り（User-Agent）は送らない**（2026-12-06〜。`src/polite-fetch.js`）。Node の既定のまま送り、ブラウザのふりはしない。
  robots.txt は「*」に加えて、前に名乗っていた PitPortResearchBot あての決まりと、Node の既定（node）あての決まりにも従う（`ROBOTS_TOKEN`）。
  名乗りをやめる前に断られていた社（タイムズ・名鉄協商）は `paused.json`（リポジトリの直下）で止めていた。取れるようになっても、
  断りが解けたのか名乗りを変えてすり抜けたのか見分けられないので、先方の許可が出るまで送らない。`paused.json` が読めないときは巡回を始めない。
  2026-12-07・12-10 に本人の判断ですべて外し、いま `paused.json`・`config.js` の paused で止めている社は無い（仕組みは残す）。

## データの使い方（エンジニア向け）

### ファイル

| パス | 内容 |
|---|---|
| `data/prices*.jsonl` | 料金スナップショット（1行=1取得、**追記型**）。`prices.jsonl`=リパーク+NPC、`prices-times.jsonl`=タイムズ、`prices-ecolo.jsonl`、`prices-navipark.jsonl`、`prices-others.jsonl`=ザ・パーク+名鉄協商 |
| `data/parking-latest.csv` | 全物件の**最新状態のみ**をフラット化したCSV（BOM付き・Excel可） |
| `data/carshare-times.jsonl` | タイムズの駐車場にタイムズカー（カーシェア）があるか（`on`）とステーション番号（`scd`）。料金のために取っているページから読むので追加の取得なし。台数は無い。1行＝1物件の状態で、変わったときだけ追記 |
| `data/carshare-mitsui.jsonl` | 三井のカーシェアーズのステーション（名前・住所・座標・台数・車種クラス別の台数）。`crawl-carshares.yml` で週1回1巡。変わったときだけ追記、見なくなったら `gone:1`。予約・空き状況は取らない。サイトポリシーが私的利用の範囲のため、社内の分析にとどめ転載しない |
| `data/*-crawl-state.json` ほか | ローリング巡回の内部状態（分析には不要） |
| `data/<一覧型の社>-crawl-state.json`・`-ids.txt` | NPC・ザ・パーク・GSパーク・パークネット・エムデンの物件ごとの「一覧を全部取れた回に最後に載っていた日」（`{番号: "YYYY-MM-DD"}`・UTC の日付）と今の一覧（1行1件）。一覧から消えた物件は前の日付のまま残る。分析リポジトリが「最後に確かめた日」に使う（`src/list-state.js`） |

### レコードスキーマ（JSONL 1行）

```jsonc
{
  "operator": "ecolo",            // times | repark | thepark | mkp | npc | navipark | ecolo
  "parkId": "6901",               // 事業者内で一意（operator+parkId が物件キー）
  "name": "エコロパーク ◯◯駐車場",
  "address": "広島県広島市南区…",
  "lat": 34.88, "lng": 132.46,    // 無い事業者もある（タイムズ等は null → 住所で扱う）
  "capacity": 6,                  // 収容台数（不明なら null）
  "openingHours": "24時間",
  "unitCharges": [                 // 通常料金（時間貸し単価）。複数=時間帯/曜日で異なる
    { "timeRange": "08:00-20:00", // 適用時間帯（無い事業者もある）
      "scope": "月~金",           // 適用曜日（省略時は全日）
      "perMinutes": 30, "amountYen": 200 }
  ],
  "maxFees": [                     // 最大料金。複数併存あり
    { "scope": "全日",
      "condition": "24時間",      // 例: "24時間" / "20:00～8:00以内" / "駐車後24時間 最大料金"
      "type": "night",            // 正規化済みの型（night/daytime/d24h）。無い場合は condition から判断
      "amountYen": 500 }
  ],
  "changedFromPrev": true,         // 前回取得時から内容が変わったスナップショットに立つフラグ
  "fetchedAt": "2026-07-10T04:52:08.261Z",  // 取得日時（改定日そのものではない点に注意）
  "sourceUrl": "https://…"        // 取得元の公開ページ
}
```

### 読み方の基本（Node.js）

```js
import fs from "node:fs";
// 物件ごとの最新状態
const latest = new Map();
for (const f of fs.readdirSync("data").filter(f => /^prices.*\.jsonl$/.test(f))) {
  for (const line of fs.readFileSync(`data/${f}`, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line);
    const k = `${r.operator}:${r.parkId}`;
    if (!latest.has(k) || r.fetchedAt > latest.get(k).fetchedAt) latest.set(k, r);
  }
}
// 料金改定の抽出: 物件ごとに時系列に並べ、changedFromPrev の行で前行と料金を比較する
```

Python なら `pandas.read_json("data/prices-ecolo.jsonl", lines=True)`。

### 分析時の注意（重要）

1. **追記型**: 同一物件の行が複数ある。最新状態が欲しければ `fetchedAt` 最大の行を取る。
2. **`fetchedAt` は「確認日」**: 実際の改定はその1〜3日前の可能性がある（巡回間隔ぶん）。
3. **初回補完**: 前回取得が空（units/maxes とも無し）→ 値ありへの変化は改定ではなくデータ補完。
4. **フラップ**: 「1回だけ観測された状態が直後に完全に元へ戻る」ことがある
   （イベント日料金の一時掲出・ページの表示ゆらぎ）。改定として扱わないこと。
5. **イベント日料金**: `scope` に「イベント」を含む行は期間限定の掲出。恒常料金と区別する。
6. **タイムズの「月～金」**: ページ内部タグ由来で、土日祝の別建てが無ければ実質「全日」。
7. 日本語の物件名・住所は **NFC/NFD の正規化差**に注意（macOSと比較する場合は `normalize("NFC")`）。

### 単価の比較は「円/分」で

`40分100円`（2.5円/分）と `60分200円`（3.3円/分）は同じ「◯◯円」でも水準が違う。
比較は `amountYen / perMinutes` に揃えることを推奨。

## 利用ポリシー

各社の公開ページから収集した情報です。社内・関係者の分析用途を想定しています。
**一般向けの再配布・商用の料金比較サービス等への転用はご遠慮ください。**
問い合わせ: jiyong.kang@landit.co.jp

## 構成（開発者向け）

- `src/` — 事業者別クローラ（`node src/run.js`）。`config.js` に節度設定を集約
- `cloudrun/` — 定期実行（Google Cloud の Cloud Run ジョブ・東京。2026-12-07 に GitHub Actions から移した）。起動のしかたは下の「定期実行の起動」
- 分析・レポート生成は別リポジトリ（private）で行い、本リポジトリのデータを参照する

## 定期実行の起動

**2026-12-07 から、巡回は Google Cloud（poc-aimo）の Cloud Run ジョブ（東京・asia-northeast1）で動く**（本人「クローリングを GCP から」「Cloud Run で進めて」）。
それまでは GitHub Actions（米国のサーバー）で、Cloud Scheduler の `crawl-parking-vacancy-hourly` が `crawl.yml` を毎時起動し、そこから各ワークフローを起動していた
（GitHub の cron は数時間遅れ・抜けがあったため 2026-10-18 から）。
巡回の中身（`src/run.js`・`config.js`）・名乗らない・robots.txt・間隔・1回の件数・止めている社（`paused.json`）・起動の時と回数は変えていない。
変わったのは走らせる場所と起動のしかただけ。

- **流れ**: Cloud Scheduler（`<ジョブ>-cloudrun`・JST）→ Cloud Run ジョブ（`cloudrun/entry.sh`）→ 同じジョブの前の回が動いていれば待つ →
  このリポジトリの main を取り出す（古い日の満空・dashboard.html・統一 CSV は取り出さない）→ `cloudrun/job.sh <ジョブ>`（もとのワークフローの手順）→
  コミットして main に送る（書き込みはデプロイキー。秘密の鍵は Secret Manager の `crawler-deploy-key` にだけある）。
- 巡回のコードは毎回 main から取り出すので、**main に入れた直しは次の回から効く**（GitHub のときと同じ）。入れ物（`cloudrun/Dockerfile`・`entry.sh`・`gcp.mjs`）を直したときだけ
  `bash cloudrun/setup.sh image` と `bash cloudrun/setup.sh jobs` で作り直す。
- 時刻表は `cloudrun/jobs.json`。`test/cloudrun.test.js` が GitHub のときの時刻・回数と同じかを確かめる。

| ジョブ（health の名前） | 起動 | JST の時（07分） | 1日の回数 |
|---|---|---|---|
| `crawl-parking-prices`（NPC・リパーク） | Cloud Scheduler | 毎時 | 24 |
| `crawl-times` | 毎時の回が時間割どおりに起動 | 昼9〜14時・夕方15〜20時・夜〜朝21〜翌8時から1回ずつ（日ごとにずらす） | 3 |
| `crawl-others`（ザ・パーク） | Cloud Scheduler | 10・16・22時 | 3 |
| `crawl-npc`（NPC の満空を27分おきに11回） | Cloud Scheduler | 4・10・16・22時 | 4 |
| `crawl-navipark` | Cloud Scheduler | 11・17・23時 | 3 |
| `crawl-extra`（キョウテク・ル・パルク・GSパーク・ショウワパーク・TOBU PARK） | Cloud Scheduler | 11・23時 | 2 |
| `crawl-ecolo` | Cloud Scheduler | 1・13・19時 | 3 |
| `crawl-extra2`（スペース二十四・JQパークス・パークネットほか） | Cloud Scheduler | 2・14時 | 2 |
| `crawl-extra3`（タマパーク・近鉄不動産〈保留〉ほか） | Cloud Scheduler | 5・17時 | 2 |
| `crawl-tokyo`（コインパーク・パークジャパン・Park1st.） | Cloud Scheduler | 0・12時 | 2 |
| `crawl-carshares` | Cloud Scheduler | 3時（1巡が終わって7日たつまでは何もせず終わる） | 1 |
| `publish`（dashboard.html・統一CSV） | Cloud Scheduler | 6時（studio-data の7:30より前） | 1 |
| `import-ypark.yml`（ユアー・パーキングの一覧の取り込み） | GitHub Actions（人が `data/ypark-inbox/` に置いたとき。2026-12-14 からは、ふだんは Mac で取る） | ― | 置いたとき |

- **止めている社**（`paused.json`・`config.js` の paused）は、場所が変わっても止めたまま。タイムズ・名鉄協商・スペース二十四・小田急に加え、
  JQパークス（2026-12-07 の回から 403）も移すときに止めた。東京から取れても、断りが解けたのか場所を変えてすり抜けたのか見分けられないため、先方の許可が出るまで止める。
  東京からも断られた社は、ふだんどおり取りに行くのをやめる（回り込まない）。
  - 2026-12-07 タイムズ・名鉄協商（本人「許可は取れた」）、12-10 JQパークス・スペース二十四（本人「3件ともクラウドランで問題ないことを確認取れた」）、
    同じ日に小田急（本人「クラウドランにして」）を外した。ユアー・パーキングも同じ日に `crawl-extra` の巡回へ戻した（11/09〜12/10 は自動では取っていなかった）。
    どの社も、東京から robots.txt や一覧が 401・403 なら、その回は物件のページを取りに行かない。
  - 2026-12-14 名鉄協商・ユアー・パーキング・小田急は Cloud Run の巡回から外した。東京の出口は robots.txt が 403 のままで、先方から「Mac からなら取ってよい」と
    返事をもらった（本人）。本人が言ったときだけ、本人の Mac から取る（定期には回さない）。書く先は Cloud Run のときと同じ
    `prices-others.jsonl`・`prices-extra.jsonl`・`prices-extra3.jsonl`、health は `data/health/crawl-mac-<社>.json`（朝の知らせは読まない）。
- コインパーク・パークジャパン・Park1st. は日本の外からのアクセスを止めている（地域の制限）ので、2026-11-28 から東京の Cloud Build で取っていた（本人「東京からとって」）。
  いまは全部が東京なので、ほかと同じ1つのジョブ（`crawl-tokyo`）になった。
- 同じジョブの回は重ならない（前の回が動いていれば終わるまで待つ。待ちの最長を過ぎたらその回はやめる）。10分以内に同じジョブが2回起動されたら、2回目はやめる。
- 手で1回だけ動かす: `gcloud run jobs execute crawl-ecolo --region asia-northeast1 --project poc-aimo`。状態は `bash cloudrun/setup.sh status`。
- 一覧の守りを一時的に外す（もと GitHub の変数 `LIST_SHRINK_OK`）: `gcloud run jobs update <ジョブ> --update-env-vars LIST_SHRINK_OK=<社>`（回ったら `--remove-env-vars LIST_SHRINK_OK`）。
- 戻すとき: `bash cloudrun/setup.sh rollback`（新しい起動を止め、`crawl-parking-vacancy-hourly` を動かす）＋ 移したコミットを `git revert`（ワークフローが戻る）。
- Cloud Scheduler か Cloud Run が止まると、すべての巡回が止まる。各ジョブの health（`data/health/*.json`）の `at` が更新されなくなり、レポートスタジオの朝の知らせに出る。
