// Cloud Run ジョブの中から Google Cloud に聞くこと・頼むこと（2026-12-07〜。イメージに焼き込む）。
// 使い方:
//   node gcp.mjs wait-turn          … 同じジョブの前の回が動いていれば、終わるまで待つ（GitHub の concurrency・cancel-in-progress: false と同じ）
//   node gcp.mjs run-job <ジョブ名>  … 別のジョブを1回起動する（毎時の回がタイムズを時間割どおりに起動する）
// 認証は Cloud Run のメタデータサーバーのトークン（このジョブのサービスアカウント）。鍵は置かない。
// 終了コード: 0 = 進めてよい・起動した / 10 = この回はやめる（前の回が終わらない・同じ回の二重起動） / 1 = 失敗
//
// wait-turn の決まり:
//   - 自分より前に作られ、まだ終わっていない回があれば、30秒おきに見て、終わるまで待つ（最長 WAIT_MAX_MIN 分。既定 30）。
//     待っても終わらなければ、この回はやめる（同じ状態のファイルを2つの回が同時に書かないように）。
//   - 自分の DEDUPE_MIN 分（既定 10）前までに作られた回があれば、同じ回の二重起動（Cloud Scheduler の再試行など）とみなしてやめる。
//   - Google Cloud に聞けないとき（権限・通信）は、知らせを出して進める（時刻表では回と回が重ならないので、待つのは念のため）。
import { pathToFileURL } from "node:url";

const META = "http://metadata.google.internal/computeMetadata/v1";
const meta = async (p) => {
  const r = await fetch(`${META}/${p}`, { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`メタデータ ${p}: HTTP ${r.status}`);
  return r.text();
};
const token = async () => JSON.parse(await meta("instance/service-accounts/default/token")).access_token;
const where = async () => {
  const project = process.env.GOOGLE_CLOUD_PROJECT || (await meta("project/project-id"));
  const region = process.env.CLOUD_RUN_REGION || (await meta("instance/region")).split("/").pop();
  return `https://run.googleapis.com/v2/projects/${project}/locations/${region}`;
};
const api = async (url, init = {}) => {
  const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json", ...(init.headers || {}) } });
  const body = await r.text();
  if (!r.ok) throw new Error(`${init.method || "GET"} ${url.replace(/^https:\/\/run\.googleapis\.com\/v2\//, "")}: HTTP ${r.status} ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : {};
};
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const execId = (name) => String(name || "").split("/").pop();

/** 同じジョブの回の一覧（新しい順に最大50）から、自分と、自分より前でまだ終わっていない回を出す（テストのため export） */
export function judgeTurn(executions, me, nowMs, dedupeMin) {
  const mine = executions.find((e) => execId(e.name) === me);
  if (!mine) return { go: true, note: `自分の回（${me}）が一覧に無いので、待たずに進めます` };
  const myAt = Date.parse(mine.createTime);
  const older = executions.filter((e) => execId(e.name) !== me && Date.parse(e.createTime) < myAt);
  const dup = older.find((e) => myAt - Date.parse(e.createTime) < dedupeMin * 60e3);
  if (dup) return { go: false, dup: true, note: `${dedupeMin}分以内に同じジョブの回（${execId(dup.name)}）が起動されているので、二重の起動とみなしてやめます` };
  const running = older.filter((e) => !e.completionTime);
  if (running.length) return { go: false, wait: true, note: `前の回（${running.map((e) => execId(e.name)).join("・")}）が終わるのを待ちます` };
  return { go: true, note: "前の回はありません" };
}

async function waitTurn() {
  const job = process.env.CLOUD_RUN_JOB, me = process.env.CLOUD_RUN_EXECUTION;
  if (!job || !me) { console.log("Cloud Run の外なので、前の回は見ません"); return 0; }
  const maxMin = Number(process.env.WAIT_MAX_MIN || 30), dedupeMin = Number(process.env.DEDUPE_MIN || 10);
  const t0 = Date.now();
  let base;
  try { base = await where(); } catch (e) { console.log(`::warning:: 前の回を確かめられないので、そのまま進めます（${e.message}）`); return 0; }
  for (let i = 0; ; i++) {
    let list;
    try { list = (await api(`${base}/jobs/${job}/executions?pageSize=50`)).executions || []; }
    catch (e) { console.log(`::warning:: 前の回を確かめられないので、そのまま進めます（${e.message}）`); return 0; }
    const j = judgeTurn(list, me, Date.now(), dedupeMin);
    if (i === 0 || !j.wait) console.log(j.note);
    if (j.go) return 0;
    if (j.dup) return 10;
    if (Date.now() - t0 > maxMin * 60e3) { console.log(`${maxMin}分待っても前の回が終わらないので、この回はやめます`); return 10; }
    await sleep(30e3);
  }
}

async function runJob(name) {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(name || "")) { console.log(`ジョブの名前が正しくありません: ${name}`); return 1; }
  try {
    const op = await api(`${await where()}/jobs/${name}:run`, { method: "POST", body: "{}" });
    console.log(`起動しました: ${name}（${execId(op.metadata?.name) || "回の番号は不明"}）`);
    return 0;
  } catch (e) { console.log(`::warning:: ${name} を起動できませんでした（${e.message}）`); return 1; }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [cmd, arg] = process.argv.slice(2);
  const code = cmd === "wait-turn" ? await waitTurn() : cmd === "run-job" ? await runJob(arg) : (console.log(`使い方: node gcp.mjs wait-turn | run-job <ジョブ名>`), 1);
  process.exit(code);
}
