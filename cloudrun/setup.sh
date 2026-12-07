#!/usr/bin/env bash
# 巡回の Cloud Run ジョブを作る・直す・切り替える（2026-12-07〜。手元の Mac から動かす。gcloud と gh にログインしていること）。
# 本人「クローリングを GCP から実施に変更」→「Cloud Run で進めて」（2026-12-07）。
#
#   bash cloudrun/setup.sh image      … 入れ物（cloudrun/ のフォルダだけ）を Cloud Build で作り、Artifact Registry に置く。entry.sh・gcp.mjs・Dockerfile を直したとき
#   bash cloudrun/setup.sh jobs       … cloudrun/jobs.json のとおりに Cloud Run ジョブを作る・直す（何回動かしても同じ形になる）
#   bash cloudrun/setup.sh schedule   … Cloud Scheduler の起動（<ジョブ>-cloudrun）を作る・直す。作るときは止めた状態で作る
#   bash cloudrun/setup.sh switch     … 切り替え: 新しい起動を動かし、GitHub を起動していた crawl-parking-vacancy-hourly を止める
#   bash cloudrun/setup.sh rollback   … 戻す: 新しい起動を止め、crawl-parking-vacancy-hourly を動かす（GitHub のワークフローは git revert で戻す）
#   bash cloudrun/setup.sh status     … ジョブと起動の状態・それぞれの最後の回
#
# 最初の1回だけ（本人の了承を得てから。2026-12-07）:
#   - サービスアカウント crawler-run（ジョブの中の人・起動する人）
#   - 書き込みの鍵: このリポジトリのデプロイキー（書き込み可）を作り、秘密の鍵は Secret Manager の crawler-deploy-key にだけ置く（手元には残さない）
#   - 優先物件の鍵: レポートスタジオの PRIORITY_KEY を Secret Manager の crawler-priority-key に写す（GitHub の STUDIO_PRIORITY_KEY と同じもの）
#   作り方はこのファイルの下の「最初の1回」（bash cloudrun/setup.sh init）。鍵の中身は画面に出さない。
#
# 一時的に一覧の守りを外す（もと GitHub の変数 LIST_SHRINK_OK）:
#   gcloud run jobs update crawl-extra --region asia-northeast1 --project poc-aimo --update-env-vars LIST_SHRINK_OK=kyotech
#   回ったら --remove-env-vars LIST_SHRINK_OK で消す（setup.sh jobs を動かしても消える）。
# 手で1回だけ動かす: gcloud run jobs execute crawl-ecolo --region asia-northeast1 --project poc-aimo
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=poc-aimo
REGION=asia-northeast1
SA=crawler-run@$PROJECT.iam.gserviceaccount.com
AR=$REGION-docker.pkg.dev/$PROJECT/crawler-run
IMAGE=$AR/runner
OLD_SCHEDULER=crawl-parking-vacancy-hourly
G=(--project "$PROJECT")

jobs_json() { node -e 'const j=require("./cloudrun/jobs.json").jobs; for (const [k,v] of Object.entries(j)) console.log([k, v.schedule || "-", v.taskTimeoutMin, v.waitMaxMin, (v.secrets||["DEPLOY_KEY"]).join(","), v.memory || "2Gi", (v.runsJobs||[]).join(",") || "-"].join("\t"))'; }

case "${1:-}" in
  init)
    gcloud iam service-accounts describe "$SA" "${G[@]}" >/dev/null 2>&1 \
      || gcloud iam service-accounts create crawler-run "${G[@]}" --display-name "巡回（parking-crawler-data）の Cloud Run ジョブ"
    gcloud artifacts repositories describe crawler-run --location "$REGION" "${G[@]}" >/dev/null 2>&1 \
      || gcloud artifacts repositories create crawler-run --repository-format docker --location "$REGION" "${G[@]}" --description "巡回の Cloud Run ジョブの入れ物"
    # 書き込みの鍵（デプロイキー）。秘密の鍵は一時フォルダで作って Secret Manager に入れ、すぐ消す
    if ! gcloud secrets describe crawler-deploy-key "${G[@]}" >/dev/null 2>&1; then
      T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
      ssh-keygen -q -t ed25519 -N '' -C "parking-crawler Cloud Run" -f "$T/key"
      gh repo deploy-key add "$T/key.pub" -R jiyongkang-ops/parking-crawler-data --allow-write -t "Cloud Run の巡回（crawler-run・2026-12-07）"
      gcloud secrets create crawler-deploy-key "${G[@]}" --replication-policy automatic --data-file "$T/key"
      rm -rf "$T"
    fi
    # 優先物件の鍵（レポートスタジオの PRIORITY_KEY を写す。画面には出さない）
    if ! gcloud secrets describe crawler-priority-key "${G[@]}" >/dev/null 2>&1; then
      gcloud run services describe parking-report-studio --region "$REGION" "${G[@]}" --format json \
        | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const e=JSON.parse(s).spec.template.spec.containers[0].env.find(x=>x.name==="PRIORITY_KEY");if(!e||!e.value)process.exit(3);process.stdout.write(e.value)})' \
        | gcloud secrets create crawler-priority-key "${G[@]}" --replication-policy automatic --data-file -
    fi
    # 鍵を読めるのは crawler- で始まる2つの秘密だけ（秘密ごとの権限は付けられない人でも、プロジェクトの条件付きの権限で絞る）
    NUM=$(gcloud projects describe "$PROJECT" --format 'value(projectNumber)')
    gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor \
      --condition "expression=resource.name.startsWith(\"projects/$NUM/secrets/crawler-\"),title=crawler-secrets-only,description=巡回の Cloud Run ジョブが読む鍵だけ" >/dev/null
    echo "最初の1回の準備ができました（サービスアカウント・入れ物の置き場・鍵2つ）"
    ;;
  image)
    TAG=$(git rev-parse --short HEAD)
    gcloud builds submit cloudrun "${G[@]}" --region "$REGION" --tag "$IMAGE:$TAG"
    gcloud artifacts docker tags add "$IMAGE:$TAG" "$IMAGE:latest" "${G[@]}"
    echo "入れ物: $IMAGE:$TAG（latest にも付けた）"
    ;;
  jobs)
    DIGEST=$(gcloud artifacts docker images describe "$IMAGE:latest" "${G[@]}" --format 'value(image_summary.digest)')
    jobs_json | while IFS=$'\t' read -r JOB SCHED TMO WAIT SECRETS MEM RUNS; do
      SEC=""
      for s in ${SECRETS//,/ }; do
        case "$s" in DEPLOY_KEY) SEC+="DEPLOY_KEY=crawler-deploy-key:latest,";; PRIORITY_KEY) SEC+="PRIORITY_KEY=crawler-priority-key:latest,";; esac
      done
      gcloud run jobs deploy "$JOB" "${G[@]}" --region "$REGION" --image "$IMAGE@$DIGEST" --service-account "$SA" \
        --cpu 1 --memory "$MEM" --tasks 1 --max-retries 0 --task-timeout "${TMO}m" \
        --set-env-vars "CRAWL_JOB=$JOB,WAIT_MAX_MIN=$WAIT,DEDUPE_MIN=10" --set-secrets "${SEC%,}" \
        --labels app=parking-crawler --quiet >/dev/null
      # 中の人が、同じジョブの回の一覧を見る（前の回を待つ）・起動できる（Cloud Scheduler・毎時の回からタイムズ）
      for role in roles/run.viewer roles/run.invoker; do
        gcloud run jobs add-iam-policy-binding "$JOB" "${G[@]}" --region "$REGION" --member "serviceAccount:$SA" --role "$role" >/dev/null
      done
      echo "ジョブ: $JOB（時間切れ ${TMO}分・メモリ $MEM・待ち最長 ${WAIT}分）"
    done
    ;;
  schedule)
    jobs_json | while IFS=$'\t' read -r JOB SCHED _; do
      [ "$SCHED" = "-" ] && continue
      NAME="$JOB-cloudrun"
      ARGS=(--location "$REGION" "${G[@]}" --schedule "$SCHED" --time-zone Asia/Tokyo
        --uri "https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$JOB:run" --http-method POST
        --oauth-service-account-email "$SA" --oauth-token-scope https://www.googleapis.com/auth/cloud-platform
        --max-retry-attempts 1 --min-backoff 60s --attempt-deadline 60s
        --description "巡回 $JOB を Cloud Run で起動（parking-crawler-data の cloudrun/jobs.json）")
      if gcloud scheduler jobs describe "$NAME" --location "$REGION" "${G[@]}" >/dev/null 2>&1; then
        gcloud scheduler jobs update http "$NAME" "${ARGS[@]}" --quiet >/dev/null; echo "起動を直した: $NAME（$SCHED JST）"
      else
        gcloud scheduler jobs create http "$NAME" "${ARGS[@]}" --quiet >/dev/null
        gcloud scheduler jobs pause "$NAME" --location "$REGION" "${G[@]}" >/dev/null; echo "起動を作った（止めてある）: $NAME（$SCHED JST）"
      fi
    done
    ;;
  switch|rollback)
    jobs_json | while IFS=$'\t' read -r JOB SCHED _; do
      [ "$SCHED" = "-" ] && continue
      if [ "$1" = switch ]; then gcloud scheduler jobs resume "$JOB-cloudrun" --location "$REGION" "${G[@]}" >/dev/null
      else gcloud scheduler jobs pause "$JOB-cloudrun" --location "$REGION" "${G[@]}" >/dev/null; fi
    done
    if [ "$1" = switch ]; then gcloud scheduler jobs pause "$OLD_SCHEDULER" --location "$REGION" "${G[@]}" >/dev/null; echo "切り替えました（GitHub を起動していた $OLD_SCHEDULER は止めた）"
    else gcloud scheduler jobs resume "$OLD_SCHEDULER" --location "$REGION" "${G[@]}" >/dev/null; echo "戻しました（$OLD_SCHEDULER を動かした。GitHub のワークフローは git revert で戻すこと）"; fi
    ;;
  status)
    gcloud scheduler jobs list --location "$REGION" "${G[@]}" --format 'table(name.basename(),schedule,state)' | grep -E "NAME|-cloudrun|$OLD_SCHEDULER"
    jobs_json | while IFS=$'\t' read -r JOB _; do
      gcloud run jobs executions list --job "$JOB" --region "$REGION" "${G[@]}" --limit 1 \
        --format "value(metadata.name,status.completionTime,status.succeededCount,status.failedCount)" 2>/dev/null | sed "s/^/$JOB  /" || echo "$JOB  （まだありません）"
    done
    ;;
  *)
    sed -n '2,25p' "$0"; exit 2 ;;
esac
