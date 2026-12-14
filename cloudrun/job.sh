#!/usr/bin/env bash
# 巡回ごとの手順（2026-12-07〜。Cloud Run ジョブで動く）。cloudrun/entry.sh がリポジトリの main を取り出したあとに呼ぶ。
# 中身は、それまでの GitHub Actions のワークフロー（.github/workflows/crawl*.yml・publish.yml）の手順をそのまま移したもの。
# 巡回の中身（src/run.js・config.js）・名乗らない・robots.txt・間隔・1回の件数・止めている社（paused.json）は何も変えていない。
# 変わったのは走らせる場所（GitHub の米国のサーバー → Google Cloud の東京）と起動のしかた（cloudrun/jobs.json・cloudrun/setup.sh）だけ。
#
# 使い方: bash cloudrun/job.sh <ジョブ名>   （ジョブ名は cloudrun/jobs.json のキー。health のファイル名＝もとのワークフロー名）
# 終わり方: 巡回が失敗・時間切れ、または送れなかったら 0 以外で終わる（Cloud Run の回が「失敗」になる）。
#           巡回が途中で止まっても、そこまでの結果と巡回の状態はコミットして送る（もとの if: always() と同じ）。
set -uo pipefail
JOB=${1:?ジョブ名を指定してください}
export HEALTH_NAME="$JOB"
stamp() { date -u +%Y-%m-%dT%H:%MZ; }
# 今の JST の通し日（1〜366）と時。日本時間は UTC と9時間ちょうどの差なので足し算で出す（イメージにタイムゾーンの表が無くても同じ。
# FAKE_NOW（エポック秒）はテストのため）
jst_day_hour() {
  node -e 'const t = (Number(process.env.FAKE_NOW) || Date.now() / 1000) + 9 * 3600, d = new Date(t * 1000);
    console.log(Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1, d.getUTCHours())'
}

export npm_config_update_notifier=false
if [ -z "${SKIP_NPM:-}" ]; then
  npm ci --no-audit --no-fund --loglevel=error || { echo "npm ci に失敗しました（巡回していません）"; exit 1; }
fi

CRAWL_CODE=0
# $1=分。その分で node に SIGINT を送る（もとの手順の timeout-minutes と同じ。node はそこまでの巡回状態と health を書いてすぐ終わる。
# src/run.js の最後）。30秒たっても終わらなければ止める。残り=node の引数
crawl() {
  local min=$1; shift
  timeout -s INT -k 30 "${min}m" node "$@"
  CRAWL_CODE=$?
  if [ "$CRAWL_CODE" = 124 ]; then echo "${min}分たったので巡回を止めました（そこまでの結果と巡回の状態は残します）"; fi
  return 0
}

# $1=コミットの文。残り=コミットするもの（* を含む形は広げる。無いものは飛ばす）。
# 追記の取り合い（同じ時に別の回が送った）: data/*.jsonl は .gitattributes の union で両方の行を残し、ほかの衝突（状態のファイル）は自分の側を採る。
# 取り出していないファイル（古い満空など）は --sparse で触らない（消えたり変わったりしない）
PUSH_CODE=0
commit_push() {
  local msg=$1; shift
  local p x files=()
  for p in "$@"; do
    # shellcheck disable=SC2206
    local ex=($p)
    for x in "${ex[@]}"; do [ -e "$x" ] && files+=("$x"); done
  done
  if [ "${#files[@]}" -gt 0 ]; then git add --sparse -A -- "${files[@]}"; fi
  if git diff --cached --quiet; then echo "変化なし。コミットしません。"; return 0; fi
  git commit -q -m "$msg"
  git show --stat --format='コミット: %h %s' HEAD | tail -n +1 | head -20
  if [ -n "${NO_PUSH:-}" ]; then echo "送りません（書き込みの鍵が無い回）"; return 0; fi
  local i
  for i in 1 2 3 4 5 6; do
    # 試しの回（main 以外に送る）は main を取り込まない（取り出したブランチと main の履歴は浅い取り出しではつながらない）
    if [ "${PUSH_BRANCH:-main}" = main ] && ! git pull -q --no-rebase --no-edit origin main; then
      git diff --name-only --diff-filter=U | xargs -r git checkout --ours --
      git add --sparse -A
      git commit -q --no-edit
    fi
    if git push -q origin "HEAD:refs/heads/${PUSH_BRANCH:-main}"; then echo "送りました（${PUSH_BRANCH:-main}）"; return 0; fi
    echo "push retry $i"; sleep $((RANDOM % 8 + 3))
  done
  echo "送れませんでした（6回試した）"; PUSH_CODE=1
}

# タイムズの時間割（2026-10-17〜。もとは crawl.yml の dispatch ジョブ）。$1=JST の通し日（1〜366）→ 起動する3つの時。
# 昼 9〜14時（6日で一巡）・夕方（昼の6時間後）・夜〜朝 21〜翌8時（12日で一巡）。回と回の間はいつも6時間以上
times_hours() {
  local D=$1 A
  A=$(( 9 + (D + 5) % 6 ))
  echo "$A $(( A + 6 )) $(( (21 + (7 * D + 11) % 12) % 24 ))"
}

case "$JOB" in
  crawl-parking-prices)
    # 毎時（NPC 全国の満空・料金＋リパークのローリング）。もとは crawl.yml
    # レポートスタジオから「厚く見てほしい物件」を受け取る。取れなければ前回コミットした一覧をそのまま使う
    if [ -n "${PRIORITY_KEY:-}" ] && curl -sf --max-time 60 -H "x-cron-key: $PRIORITY_KEY" \
         https://advisor.aimo-parking.com/api/cron/priority-lots -o /tmp/priority.json \
       && node -e "const j=require('/tmp/priority.json'); if(!j.byOp) process.exit(1); console.log('priority', JSON.stringify(j.counts))"; then
      mv /tmp/priority.json data/priority-lots.json
    else
      echo "優先一覧を取れなかったので前回のものを使う（$(test -f data/priority-lots.json && echo あり || echo なし)）"
    fi
    unset PRIORITY_KEY
    # タイムズの回の起動（時間割どおり。止めている間も起動し、paused として health を書く）
    read -r D H < <(jst_day_hour)
    echo "JST ${H}時の回（今日のタイムズは $(times_hours "$D" | sed 's/ /・/g')時）"
    for X in $(times_hours "$D"); do
      if [ "$X" -eq "$H" ]; then node "${GCP_HELPER:-/app/gcp.mjs}" run-job crawl-times || true; fi
    done
    export CRAWL_ONLY="npc,repark"
    export ROLLING_BUDGET_MIN="50"   # 取得の予算。毎時の間隔60分に収める（優先物件の回はそのぶん全国のローリングが減る）
    export ROLLING_END_BY_MIN="2"    # 取得は次の時の02分までに終える（src/run-budget.js）
    export ROLLING_PASSES="1"
    export PAGE_CACHE_MS="0"         # NPC は1リクエストで全国分。6時間キャッシュに当たると空振りする
    crawl 60 src/run.js
    # dashboard.html・parking-latest.csv は publish で1日1回作る（毎時作ると git が太る）
    commit_push "chore: update npc+repark prices ($(stamp))" \
      data/prices.jsonl data/repark-crawl-state.json data/repark-sitemap.xml 'data/*.fetched' \
      data/repark-map-ids.txt data/npc-crawl-state.json data/npc-ids.txt \
      'data/vacancy-*.jsonl' data/vacancy-lots.jsonl data/priority-lots.json 'data/health/*.json'
    ;;
  crawl-npc)
    # NPC の満空を27分おきに11回（料金は書かない。NPC の物件ごとの記録を書くのは毎時の回だけ）
    export CRAWL_ONLY="npc"
    export NPC_REPEAT="11" NPC_INTERVAL_MIN="27" NPC_SKIP_FIRST="1" PAGE_CACHE_MS="0"
    export VACANCY_ONLY="1"
    crawl 320 src/run.js
    commit_push "chore: npc vacancy across hours ($(stamp))" data/
    ;;
  crawl-times)
    # 止めている間（paused.json）は何も取りに行かず、health に paused と書いて終わる
    export CRAWL_ONLY="times" OUT_FILE="data/prices-times.jsonl"
    export ROLLING_BUDGET_MIN="90" ROLLING_PASSES="1"
    crawl 110 src/run.js
    commit_push "chore: update times prices ($(stamp))" data/
    ;;
  crawl-others)
    # ザ・パーク（1日1回・約30分）。名鉄協商は 2026-12-14 から Mac で取る（本人「取れた3社はMacから取る。私が別途指示した時に実施する」。
    # Cloud Run の東京の出口は robots.txt が 403 のまま。Mac の台本は本人の手元の mac-crawl/run.sh・health は crawl-mac-<社>）
    export CRAWL_ONLY="thepark" OUT_FILE="data/prices-others.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update others (thepark) prices ($(stamp))" data/
    ;;
  crawl-navipark)
    export CRAWL_ONLY="navipark" OUT_FILE="data/prices-navipark.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update navipark prices ($(stamp))" data/
    ;;
  crawl-extra)
    # ユアー・パーキングは 2026-12-14 から Mac で取る（名鉄協商と同じ。12/10〜12/13 は Cloud Run で取りに行き、robots.txt が 403 だった）
    export CRAWL_ONLY="kyotech,leparc,gspark,showapark,tobupark" OUT_FILE="data/prices-extra.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update extra (kyotech/leparc/gspark/showapark/tobupark) prices ($(stamp))" data/
    ;;
  crawl-ecolo)
    export CRAWL_ONLY="ecolo" OUT_FILE="data/prices-ecolo.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update ecolo prices ($(stamp))" data/
    ;;
  crawl-extra2)
    export CRAWL_ONLY="space24,jqparks,parknet,mecparks,sanpark,trustpark,fruitpark,izumipark,yourspark,keiseipark" OUT_FILE="data/prices-extra2.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update extra2 prices ($(stamp))" data/
    ;;
  crawl-extra3)
    # 小田急は 2026-12-14 から Mac で取る（名鉄協商と同じ。12/10〜12/13 は Cloud Run で取りに行き、robots.txt が 403 だった）
    export CRAWL_ONLY="tamapark,anabuki,mden,kintetsu,tokyulifia,seiwapark,systempark,comnet,keio,carmax,maypark,dparking" OUT_FILE="data/prices-extra3.jsonl"
    crawl 340 src/run.js
    commit_push "chore: update extra3 prices ($(stamp))" data/
    ;;
  crawl-tokyo)
    # 日本の外からつながらない3社（2026-11-28〜。それまでは GitHub から東京の Cloud Build に送っていた）。いまは全部が東京なので、ほかの回と同じ形
    export CRAWL_ONLY="coinpark,parkjapan,park1st" OUT_FILE="data/prices-tokyo.jsonl"
    crawl 170 src/run.js
    commit_push "chore: update tokyo (coinpark/parkjapan/park1st) prices ($(stamp))" data/
    ;;
  crawl-carshares)
    # 1巡が終わって7日たつまでは何もせず終わる
    export CARSHARE_BUDGET_MIN="200" CARSHARE_CYCLE_DAYS="7"
    crawl 220 src/carshares.js
    commit_push "chore: update carshares stations ($(stamp))" data/
    ;;
  publish)
    # dashboard.html（約22MB）と統一 CSV（約24MB）を1日1回作る。読むのは data/prices*.jsonl だけ（外には取りに行かない）
    crawl 15 src/dashboard.js
    if [ "$CRAWL_CODE" = 0 ]; then crawl 15 src/export-csv.js; fi
    if [ "$CRAWL_CODE" = 0 ]; then commit_push "chore: publish dashboard + csv ($(stamp))" dashboard.html data/parking-latest.csv; fi
    ;;
  *)
    echo "知らないジョブです: $JOB"; exit 2 ;;
esac

if [ "$CRAWL_CODE" != 0 ]; then echo "巡回の終わり方が 0 ではありませんでした（$CRAWL_CODE）"; exit 1; fi
exit "$PUSH_CODE"
