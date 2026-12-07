# 巡回を Cloud Run ジョブで動かす入れ物（2026-12-07〜）。中身は入口（entry.sh）と Google Cloud への問い合わせ（gcp.mjs）だけで、
# 巡回のコードは毎回リポジトリの main から取り出す（entry.sh）。作り方は cloudrun/setup.sh image（このフォルダだけを送る）。
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates curl procps \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# github-known-hosts は GitHub が公開している SSH の鍵（https://api.github.com/meta の ssh_keys。2026-12-07 に写した）。送り先の確かめに使う
COPY entry.sh gcp.mjs github-known-hosts /app/
RUN chmod +x /app/entry.sh && mkdir -p /work
ENTRYPOINT ["/app/entry.sh"]
