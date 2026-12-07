#!/usr/bin/env bash
# Cloud Run ジョブの入口（2026-12-07〜。イメージに焼き込む。直したらイメージを作り直す＝cloudrun/setup.sh image）。
# 巡回の中身はイメージに入れない。毎回このリポジトリの main を取り出し、その cloudrun/job.sh を動かす
# （GitHub Actions のときと同じく、main に入れた直しは次の回から効く）。
#
# 流れ:
#   1. 同じジョブの前の回が動いていれば、終わるまで待つ（gcp.mjs wait-turn）
#   2. main を取り出す。大きい古い満空（data/vacancy-<日付>.jsonl）は取り出さない（下の SPARSE）。
#      Cloud Run の書き込める場所はメモリなので、全部（約1GB・毎日9MBずつ増える）を出すとメモリが要る
#   3. 送り（push）だけを書き込みの鍵（デプロイキー。Secret Manager の DEPLOY_KEY）で行う。取り出しは鍵なし（公開リポジトリ）
#   4. cloudrun/job.sh <ジョブ名> を動かす（巡回・コミット・送り）
#
# 環境変数（cloudrun/setup.sh がジョブに付ける）:
#   CRAWL_JOB   … ジョブ名（cloudrun/jobs.json のキー。health のファイル名もこれ）
#   DEPLOY_KEY  … 送りに使う鍵（Secret Manager）。無ければ送らない（試しの回）
#   PUSH_BRANCH … 送り先のブランチ（既定 main。試しの回は別のブランチにする）
#   SOURCE_BRANCH … 取り出すブランチ（既定 main。まだ main に入れていない手順を試すとき）
#   WAIT_MAX_MIN・DEDUPE_MIN … gcp.mjs の待ち方
set -uo pipefail
JOB=${CRAWL_JOB:?CRAWL_JOB がありません}
REPO_URL=${REPO_URL:-https://github.com/jiyongkang-ops/parking-crawler-data.git}
PUSH_URL=${PUSH_URL:-git@github.com:jiyongkang-ops/parking-crawler-data.git}
export PUSH_BRANCH=${PUSH_BRANCH:-main}
APP=$(cd "$(dirname "$0")" && pwd)
W=${WORK_DIR:-/work}/repo

# 日本時間の日付（きのう・きょう・あした）と今の時刻。UTC に9時間を足して出す（イメージにタイムゾーンの表が無くても同じ。FAKE_NOW はテストのため）
read -r YESTERDAY TODAY TOMORROW NOW_JST < <(node -e 'const t = (Number(process.env.FAKE_NOW) || Date.now() / 1000) * 1000 + 9 * 3600e3;
  const d = (k) => new Date(t + k * 864e5).toISOString().slice(0, 10);
  console.log(d(-1), d(0), d(1), new Date(t).toISOString().slice(11, 16))')
echo "== ${JOB}（${TODAY} ${NOW_JST} JST・回 ${CLOUD_RUN_EXECUTION:-手元}）"

node "$APP/gcp.mjs" wait-turn
case $? in 0) ;; 10) exit 0 ;; *) echo "前の回を確かめる手順が失敗しました"; exit 1 ;; esac

# 取り出し（3回まで）。--depth 1 は GitHub Actions の取り出しと同じ。blob:none＋sparse で、要るファイルの中身だけを取る
rm -rf "$W"; mkdir -p "$(dirname "$W")"
for i in 1 2 3; do
  if git clone -q --depth 1 --filter=blob:none --sparse --branch "${SOURCE_BRANCH:-main}" "$REPO_URL" "$W"; then break; fi
  rm -rf "$W"; [ "$i" = 3 ] && { echo "リポジトリを取り出せませんでした（巡回していません）"; exit 1; }
  sleep $((i * 15))
done
cd "$W" || exit 1

# 取り出すファイル: 全部から、日ごと・月ごとの満空を外し、きのう・きょう・あした（JST）の分だけ戻す。
# 巡回が書くのはその日の分だけ（src/run.js の vacancyFile）。古い日の満空は読まない（読むのは publish の prices*.jsonl だけ）。
# dashboard.html・parking-latest.csv（合わせて約45MB）は publish だけが書くので、ほかの回では出さない。
# 出していないファイルは git の skip-worktree になり、コミット・取り込み（pull）で消えたり変わったりしない。
SPARSE=('/*' '!/data/vacancy-20[0-9][0-9]-[0-9][0-9]-[0-9][0-9].jsonl' '!/data/vacancy-20[0-9][0-9]-[0-9][0-9].jsonl')
for d in "$YESTERDAY" "$TODAY" "$TOMORROW"; do SPARSE+=("/data/vacancy-$d.jsonl"); done
if [ "$JOB" != "publish" ]; then SPARSE+=('!/dashboard.html' '!/data/parking-latest.csv'); fi
git sparse-checkout set --no-cone "${SPARSE[@]}" || { echo "取り出すファイルを決められませんでした（巡回していません）"; exit 1; }
echo "取り出し: $(git log -1 --format='%h %cd' --date=iso) ・ $(du -sh . | cut -f1)"

git config user.name "parking-crawler (Cloud Run)"
git config user.email "crawler@cloud-run.invalid"
if [ -n "${DEPLOY_KEY:-}" ]; then
  KEY=$(dirname "$W")/deploy_key
  ( umask 077; printf '%s\n' "$DEPLOY_KEY" > "$KEY" )
  git config core.sshCommand "ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$APP/github-known-hosts -o StrictHostKeyChecking=yes"
  git remote set-url --push origin "$PUSH_URL"
else
  echo "::warning:: 書き込みの鍵（DEPLOY_KEY）が無いので、この回は送りません"
  export NO_PUSH=1
fi
unset DEPLOY_KEY

export GCP_HELPER="$APP/gcp.mjs"
exec bash cloudrun/job.sh "$JOB"
