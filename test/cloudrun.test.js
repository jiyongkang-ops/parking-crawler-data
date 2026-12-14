// 巡回を Cloud Run ジョブで動かす手順のテスト（2026-12-07〜。npm test）。Google Cloud にも GitHub にも相手先のサイトにも繋がない。
//   cloudrun/jobs.json … 起動の時刻（GitHub Actions のときの時刻表のまま）・時間切れ
//   cloudrun/job.sh    … 巡回ごとの手順（もとのワークフローの中身）・タイムズの時間割
//   cloudrun/entry.sh  … 取り出し（古い満空を出さない）→ job.sh → コミット → 送り（追記の取り合いのときの合わせ方）
//   cloudrun/gcp.mjs   … 同じジョブの前の回を待つ・二重の起動をやめる
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { judgeTurn } from "../cloudrun/gcp.mjs";
import { SITEMAP_INDEX } from "../src/coinpark.js";
import { LIST_URL as PJ_LIST, detailUrl as pjUrl, parseParkjapanList } from "../src/parkjapan.js";
import { INDEX_URL as P1_INDEX, parseIndex, parseAreaList } from "../src/park1st.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JOBS = JSON.parse(fs.readFileSync(path.join(ROOT, "cloudrun/jobs.json"), "utf8")).jobs;
const JOB_SH = fs.readFileSync(path.join(ROOT, "cloudrun/job.sh"), "utf8");
const block = (job) => { const m = JOB_SH.match(new RegExp(`^  ${job}\\)\\n([\\s\\S]*?)^    ;;`, "m")); return m ? m[1] : null; };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });

// GitHub Actions のとき（crawl.yml の dispatch ジョブ）の起動の時（JST）。回数も時刻も変えない（先方への負荷を変えない）
const GITHUB_HOURS = {
  "crawl-others": [10, 16, 22], "crawl-npc": [4, 10, 16, 22], "crawl-navipark": [11, 17, 23], "crawl-extra": [11, 23],
  "crawl-ecolo": [1, 13, 19], "crawl-extra2": [2, 14], "crawl-extra3": [5, 17], "crawl-tokyo": [0, 12], "crawl-carshares": [3], "publish": [6],
};
// レポートスタジオの朝の知らせ（src/app/api/cron/crawl-health/route.ts の WORKFLOWS）が読む health のファイル名
const ADVISOR_HEALTH = ["crawl-parking-prices", "crawl-times", "crawl-npc", "crawl-others", "crawl-navipark", "crawl-ecolo", "crawl-extra", "crawl-extra2", "crawl-extra3"];

test("時刻表: GitHub のときと同じ時・同じ回数（毎時の回は毎時・タイムズは毎時の回が起動）", () => {
  assert.equal(JOBS["crawl-parking-prices"].schedule, "7 * * * *");
  assert.equal(JOBS["crawl-times"].schedule, null);
  assert.ok(JOBS["crawl-parking-prices"].runsJobs.includes("crawl-times"));
  for (const [job, hours] of Object.entries(GITHUB_HOURS)) {
    const m = JOBS[job]?.schedule?.match(/^7 ([\d,]+) \* \* \*$/);
    assert.ok(m, `${job} の起動`);
    assert.deepEqual(m[1].split(",").map(Number), hours, job);
  }
  assert.deepEqual(Object.keys(JOBS).sort(), ["crawl-parking-prices", "crawl-times", ...Object.keys(GITHUB_HOURS)].sort());
});

test("手順: jobs.json のジョブには job.sh の手順があり、job.sh の手順は全部 jobs.json にある。health の名前はもとのワークフロー名", () => {
  const cases = [...JOB_SH.matchAll(/^  ([a-z0-9-]+)\)$/gm)].map((m) => m[1]);
  assert.deepEqual(cases.sort(), Object.keys(JOBS).sort());
  for (const wf of ADVISOR_HEALTH) assert.ok(JOBS[wf], `朝の知らせが読む ${wf}`);
  assert.match(JOB_SH, /^export HEALTH_NAME="\$JOB"$/m);
});

test("時間切れ: Cloud Run の回の時間切れは、巡回を止める分＋取り出し・コミット・送りの15分より長い", () => {
  for (const job of Object.keys(JOBS)) {
    const mins = [...block(job).matchAll(/^\s+crawl (\d+) /gm)].map((m) => Number(m[1]));
    assert.ok(mins.length, job);
    const total = mins.reduce((a, b) => a + b, 0);
    assert.ok(JOBS[job].taskTimeoutMin >= total + 15, `${job}: 時間切れ ${JOBS[job].taskTimeoutMin}分 ＜ 巡回 ${total}分＋15分`);
  }
  // 毎時の回は、待ちを足しても次の次の回（2時間後）より前に終わる
  assert.ok(JOBS["crawl-parking-prices"].taskTimeoutMin + JOBS["crawl-parking-prices"].waitMaxMin < 120);
});

test("手順: 巡回する社・出力のファイルはもとのワークフローのまま（止めている社は paused.json で止める）", () => {
  const only = (job) => block(job).match(/CRAWL_ONLY="([^"]+)"/)[1];
  assert.equal(only("crawl-parking-prices"), "npc,repark");
  assert.equal(only("crawl-times"), "times");
  assert.equal(only("crawl-others"), "thepark");
  assert.equal(only("crawl-tokyo"), "coinpark,parkjapan,park1st");
  assert.match(block("crawl-extra2"), /\bjqparks\b/);
  // 名鉄協商・ユアー・パーキング・小田急は 2026-12-14 から Mac で取る（本人「取れた3社はMacから取る。私が別途指示した時に実施する」）。
  // Cloud Run のどのジョブにも入れない（東京の出口は robots.txt が 403 で、毎朝の知らせに ✕ が並んでいた）
  for (const op of ["mkp", "ypark", "odakyu"]) {
    for (const job of Object.keys(JOBS)) {
      const m = block(job).match(/CRAWL_ONLY="([^"]+)"/);
      if (m) assert.ok(!m[1].split(",").includes(op), `${job} に ${op} が入っている`);
    }
  }
  assert.doesNotMatch(only("crawl-extra"), /(^|,)ypark(,|$)/);
  assert.doesNotMatch(only("crawl-extra3"), /(^|,)odakyu(,|$)/);
  const paused = JSON.parse(fs.readFileSync(path.join(ROOT, "paused.json"), "utf8"));
  // タイムズ・名鉄協商は 2026-12-07 本人「許可は取れた」、JQパークスは 2026-12-10 本人「3件ともクラウドランで問題ないことを
  // 確認取れた」で再開（止めていない）
  for (const op of ["times", "mkp", "jqparks"]) assert.ok(!paused[op], `${op} は再開している`);
  assert.match(block("crawl-carshares"), /crawl 220 src\/carshares\.js/);
  assert.match(block("publish"), /crawl 15 src\/dashboard\.js/);
});

test("タイムズの時間割: もとの式と同じ時に、毎時の回が起動する（1年ぶん）", () => {
  const timesHours = (D) => { const A = 9 + ((D + 5) % 6); return [A, A + 6, (21 + ((7 * D + 11) % 12)) % 24]; };
  const fn = JOB_SH.match(/^times_hours\(\) \{[\s\S]*?^\}$/m)[0];
  const r = sh("bash", ["-c", `${fn}\nfor D in $(seq 1 366); do echo "$D $(times_hours $D)"; done`]);
  assert.equal(r.status, 0, r.stderr);
  for (const line of r.stdout.trim().split("\n")) {
    const [D, ...h] = line.split(" ").map(Number);
    assert.deepEqual(h, timesHours(D), `通し日 ${D}`);
  }
  const jd = JOB_SH.match(/^jst_day_hour\(\) \{[\s\S]*?^\}$/m)[0];
  // 2026-12-31 23:30 JST ＝ 14:30 UTC → 通し日 365・23時。2027-01-01 0:10 JST → 1・0時
  for (const [epoch, want] of [[Date.UTC(2026, 11, 31, 14, 30) / 1000, "365 23"], [Date.UTC(2026, 11, 31, 15, 10) / 1000, "1 0"]]) {
    const o = sh("bash", ["-c", `${jd}\njst_day_hour`], { env: { ...process.env, FAKE_NOW: String(epoch) } });
    assert.equal(o.stdout.trim(), want);
  }
  assert.match(block("crawl-parking-prices"), /run-job crawl-times/);
});

test("前の回を待つ: 前の回が動いていれば待ち、10分以内の二重の起動はやめ、それ以外は進める", () => {
  const ex = (id, at, done) => ({ name: `projects/p/locations/r/jobs/j/executions/${id}`, createTime: at, ...(done ? { completionTime: done } : {}) });
  const now = Date.parse("2026-12-07T10:30:00Z");
  const me = ex("j-me", "2026-12-07T10:07:00Z");
  assert.equal(judgeTurn([me, ex("j-a", "2026-12-07T09:07:00Z", "2026-12-07T10:01:00Z")], "j-me", now, 10).go, true);
  const w = judgeTurn([me, ex("j-a", "2026-12-07T09:07:00Z")], "j-me", now, 10);
  assert.equal(w.go, false); assert.equal(w.wait, true);
  const d = judgeTurn([me, ex("j-b", "2026-12-07T10:06:00Z", "2026-12-07T10:20:00Z")], "j-me", now, 10);
  assert.equal(d.go, false); assert.equal(d.dup, true);
  // 自分より後の回は見ない（後の回が先の回を待つ）
  assert.equal(judgeTurn([ex("j-c", "2026-12-07T11:07:00Z"), me], "j-me", now, 10).go, true);
  assert.equal(judgeTurn([], "j-me", now, 10).go, true);
});

/** 取り出し元（file:// の裸のリポジトリ）。巡回の中身（src・config.js・cloudrun）＋偽の data。node_modules はこのリポジトリのものへのリンク */
function origin() {
  const work = tmp("cr-origin-");
  for (const f of ["src", "config.js", "package.json", "package-lock.json", "paused.json", ".gitattributes", "cloudrun"]) {
    fs.cpSync(path.join(ROOT, f), path.join(work, f), { recursive: true });
  }
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(work, "node_modules"));
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), body); };
  put("data/coinpark-crawl-state.json", "{}\n");
  put("data/prices-tokyo.jsonl", '{"old":1}\n');
  put("data/vacancy-2026-10-01.jsonl", '{"v":"old"}\n');      // 古い満空（取り出さない）
  put("data/vacancy-2026-09.jsonl", '{"v":"month"}\n');
  put("data/vacancy-2026-11-28.jsonl", '{"v":"today"}\n');    // きょうの満空（取り出す）
  put("data/priority-lots.json", '{"byOp":{}}\n');
  put("dashboard.html", "<html>dash</html>\n");                // publish だけが書く（ほかの回では取り出さない）
  put("data/parking-latest.csv", "a,b\n");
  const g = (...a) => { const r = sh("git", a, { cwd: work }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  g("init", "-q", "-b", "main"); g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@x.invalid", "commit", "-qm", "init");
  const bare = tmp("cr-bare-");
  assert.equal(sh("git", ["clone", "-q", "--bare", work, bare]).status, 0);
  sh("git", ["-C", bare, "config", "uploadpack.allowFilter", "true"]);
  sh("git", ["-C", bare, "config", "uploadpack.allowAnySHA1InWant", "true"]);
  return bare;
}

/** entry.sh を手元で動かす。timeout は GNU のものが無い（macOS）ので、引数を読み捨てて動かすだけの偽物にする */
function runEntry(bare, job, routes, extraEnv = {}) {
  const dir = tmp("cr-run-");
  const bin = path.join(dir, "bin"); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "timeout"), '#!/usr/bin/env bash\nwhile [[ "$1" == -* ]]; do case "$1" in -s|-k) shift 2;; *) shift;; esac; done\nshift\nexec "$@"\n', { mode: 0o755 });
  const routesFile = path.join(dir, "routes.json"), stub = path.join(dir, "stub.mjs");
  fs.writeFileSync(routesFile, JSON.stringify(routes));
  // 巡回（src/run.js）の中だけ: 相手先への通信を差し替え、始まったときに「別の回が先に送った」コミットを取り出し元に足す（追記の取り合い）
  fs.writeFileSync(stub, `
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
// どの node でも外には繋がない（相手先のサイトにも Google Cloud にも）
const routes = JSON.parse(fs.readFileSync(${JSON.stringify(routesFile)}, "utf8"));
globalThis.fetch = async function stub(url) {
  const u = String(url);
  fs.appendFileSync(${JSON.stringify(path.join(dir, "called.txt"))}, u + "\\n");
  let r = routes[u];
  if (r === undefined) r = u.endsWith("/robots.txt") ? (routes["*robots"] ?? { status: 404 }) : (routes["*"] ?? { status: 404 });
  return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body ?? "", headers: { get: () => null } };
};
if ((process.argv[1] || "").endsWith(path.join("src", "run.js"))) {
  const { config } = await import(pathToFileURL(path.resolve("config.js")).href);
  config.minDelayMs = 0; config.coinparkMinDelayMs = 0;
  const other = fs.mkdtempSync(${JSON.stringify(path.join(dir, "other-"))});
  const g = (...a) => execFileSync("git", a, { cwd: other, stdio: "pipe" });
  g("clone", "-q", ${JSON.stringify(bare)}, ".");
  fs.appendFileSync(path.join(other, "data/prices-tokyo.jsonl"), '{"other":1}\\n');
  fs.writeFileSync(path.join(other, "data/coinpark-crawl-state.json"), '{"other":true}\\n');
  fs.appendFileSync(path.join(other, "data/vacancy-2026-10-01.jsonl"), '{"v":"other"}\\n');
  g("-c", "user.name=o", "-c", "user.email=o@x.invalid", "commit", "-qam", "other");
  g("push", "-q", "origin", "HEAD:main");
}
`);
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, CRAWL_JOB: job, REPO_URL: `file://${bare}`, PUSH_URL: `file://${bare}`,
    WORK_DIR: path.join(dir, "work"), DEPLOY_KEY: "dummy", SKIP_NPM: "1", FAKE_NOW: String(Date.UTC(2026, 10, 28, 3, 7) / 1000),
    NODE_OPTIONS: `--import ${pathToFileURL(stub).href}`, CRAWL_HOLD: "off", ROLLING_PASSES: "1", ROLLING_PER_RUN: "10",
    CLOUD_RUN_JOB: "", CLOUD_RUN_EXECUTION: "", ...extraEnv,
  };
  const p = sh("bash", [path.join(ROOT, "cloudrun/entry.sh")], { env, timeout: 120_000 });
  const calledFile = path.join(dir, "called.txt");
  const called = fs.existsSync(calledFile) ? fs.readFileSync(calledFile, "utf8").split("\n").filter(Boolean) : [];
  return { p, log: `${p.stdout}\n${p.stderr}`, work: path.join(dir, "work/repo"), called };
}
const show = (bare, f) => { const r = sh("git", ["-C", bare, "show", `main:${f}`]); return r.status === 0 ? r.stdout : null; };

test("取り出し→巡回→コミット→送り（東京の3社）: 古い満空・dashboard は取り出さず消さない、追記は両方残し、状態は自分の側", () => {
  const fx = (f) => fs.readFileSync(path.join(ROOT, "test/fixtures/more", f), "utf8");
  const cpUrl = "https://www.coinpark.info/%e3%81%82/";
  const p1Area = parseIndex(fx("park1st-index.html"))[0];
  const p1Url = parseAreaList(fx("park1st-list.html"))[0];
  const pjIds = parseParkjapanList(fx("parkjapan-list.html")).map((x) => x.id);
  const ok = (body) => ({ status: 200, body });
  const routes = {
    [SITEMAP_INDEX]: ok("<sitemapindex><sitemap><loc>https://www.coinpark.info/wp-sitemap-posts-post-1.xml</loc></sitemap></sitemapindex>"),
    "https://www.coinpark.info/wp-sitemap-posts-post-1.xml": ok(`<urlset><url><loc>${cpUrl}</loc></url></urlset>`),
    [cpUrl]: ok(fx("coinpark-a3635.html")),
    [PJ_LIST]: ok(fx("parkjapan-list.html")),
    ...Object.fromEntries(pjIds.map((id) => [pjUrl(id), ok(fx("parkjapan-1000021.html"))])),
    [P1_INDEX]: ok(fx("park1st-index.html")), [p1Area]: ok(fx("park1st-list.html")), [p1Url]: ok(fx("park1st-79.html")),
  };
  for (const a of parseIndex(fx("park1st-index.html")).slice(1)) routes[a] = ok("<p>なし</p>");
  const bare = origin();
  const r = runEntry(bare, "crawl-tokyo", routes);
  assert.equal(r.p.status, 0, r.log);
  assert.match(r.log, /送りました（main）/);
  // 通信は全部差し替えたもの（相手先には繋いでいない）。呼ばれたのは3社のものだけ
  assert.ok(r.called.length > 0 && r.called.every((u) => /coinpark\.info|parkjapan|park1st/.test(u)), r.called.join(" "));
  // 取り出し: きょうの満空はある・古い満空と dashboard は無い
  assert.ok(fs.existsSync(path.join(r.work, "data/vacancy-2026-11-28.jsonl")), r.log);
  for (const f of ["data/vacancy-2026-10-01.jsonl", "data/vacancy-2026-09.jsonl", "dashboard.html", "data/parking-latest.csv"]) assert.ok(!fs.existsSync(path.join(r.work, f)), f);
  // 送った結果: 取り出していないファイルは消えず、別の回の直しも残る
  assert.equal(show(bare, "data/vacancy-2026-10-01.jsonl"), '{"v":"old"}\n{"v":"other"}\n');
  assert.equal(show(bare, "data/vacancy-2026-09.jsonl"), '{"v":"month"}\n');
  assert.equal(show(bare, "dashboard.html"), "<html>dash</html>\n");
  // 料金の記録は両方の行（union）・巡回の状態は自分の側（巡回が書いたもの）
  const prices = show(bare, "data/prices-tokyo.jsonl").split("\n").filter(Boolean);
  assert.ok(prices.includes('{"old":1}') && prices.includes('{"other":1}'), prices.slice(0, 3).join(" "));
  assert.deepEqual([...new Set(prices.map((l) => JSON.parse(l).operator).filter(Boolean))].sort(), ["coinpark", "park1st", "parkjapan"]);
  assert.notEqual(show(bare, "data/coinpark-crawl-state.json"), '{"other":true}\n');
  const health = JSON.parse(show(bare, "data/health/crawl-tokyo.json"));
  assert.equal(health.workflow, "crawl-tokyo");
  for (const h of health.targets) assert.equal(h.ok, true, `${h.op}: ${h.reason}`);
  // コミットした人は Cloud Run の巡回（個人の名前・メールではない）
  const who = sh("git", ["-C", bare, "log", "--format=%an <%ae>", "-n", "3", "main"]).stdout;
  assert.match(who, /^parking-crawler \(Cloud Run\) <crawler@cloud-run\.invalid>$/m);
});

test("書き込みの鍵が無い回は、巡回してコミットしても送らない", () => {
  const bare = origin();
  const r = runEntry(bare, "crawl-tokyo", { "*robots": { status: 404 }, "*": { status: 404 } }, { DEPLOY_KEY: "" });
  assert.match(r.log, /書き込みの鍵（DEPLOY_KEY）が無いので、この回は送りません/);
  assert.match(r.log, /コミット: /);
  assert.doesNotMatch(r.log, /送りました/);
  // 取り出し元にあるのは、はじめのコミットと別の回のコミットだけ
  assert.deepEqual(sh("git", ["-C", bare, "log", "--format=%s", "main"]).stdout.trim().split("\n"), ["other", "init"]);
});

test("知らないジョブ名では何もしない", () => {
  const r = sh("bash", [path.join(ROOT, "cloudrun/job.sh"), "crawl-nothing"], { env: { ...process.env, SKIP_NPM: "1" }, cwd: tmp("cr-x-") });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /知らないジョブです/);
});

test("ほかのリポジトリ（分析の非公開リポジトリ）: 鍵は取り出しの前に置き、取り出すファイルは SPARSE_PATTERNS のとおり（* は広げない）", () => {
  const work = tmp("cr-other-");
  const put = (f, body, mode) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), body, mode ? { mode } : undefined); };
  // 手順は取り出したリポジトリの cloudrun/job.sh（ここでは、見えるファイルと鍵の様子を書き出すだけ）
  put("cloudrun/job.sh", '#!/usr/bin/env bash\necho "JOB=$1"\nfind . -path ./.git -prune -o -type f -print | sort\necho "SSH=${GIT_SSH_COMMAND:-none}"\necho "CORE=$(git config core.sshCommand || echo none)"\n', 0o755);
  put("data/geocode-cache.json", "{}\n");
  put("data/vacancy-2026-10-01.jsonl", "{}\n");                 // 公開リポジトリの決まりなら外れるが、ここでは取り出す
  put("reports-auto/a.html", "<p>big</p>\n");                   // 外す
  put("reports-base/b.html", "<p>big</p>\n");                   // 外す
  put("dashboard.html", "<p>big</p>\n");                        // 外す
  const g = (...a) => { const r = sh("git", a, { cwd: work }); assert.equal(r.status, 0, r.stderr); };
  g("init", "-q", "-b", "main"); g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@x.invalid", "commit", "-qm", "init");
  const bare = tmp("cr-other-bare-");
  assert.equal(sh("git", ["clone", "-q", "--bare", work, bare]).status, 0);
  sh("git", ["-C", bare, "config", "uploadpack.allowFilter", "true"]);
  // 「/*」がシェルに広げられる（/bin /etc …になる）と job.sh が取り出されず失敗する。今いるフォルダにも当たりそうな名前を置く
  const cwd = tmp("cr-other-cwd-"); fs.writeFileSync(path.join(cwd, "reports-x"), "");
  const dir = tmp("cr-other-run-");
  const p = sh("bash", [path.join(ROOT, "cloudrun/entry.sh")], { cwd, timeout: 60_000, env: {
    ...process.env, CRAWL_JOB: "analysis-x", REPO_URL: `file://${bare}`, PUSH_URL: `file://${bare}`, WORK_DIR: dir,
    DEPLOY_KEY: "dummy-key", SPARSE_PATTERNS: "/* !/reports-*/ !/dashboard.html", CLOUD_RUN_JOB: "", CLOUD_RUN_EXECUTION: "",
  } });
  const log = `${p.stdout}\n${p.stderr}`;
  assert.equal(p.status, 0, log);
  assert.match(log, /^JOB=analysis-x$/m);
  const files = log.split("\n").filter((l) => l.startsWith("./")).sort();
  assert.deepEqual(files, ["./cloudrun/job.sh", "./data/geocode-cache.json", "./data/vacancy-2026-10-01.jsonl"]);
  // 鍵は取り出しの前に置かれ（ssh の取り出し元でも使える）、送りにも同じ鍵を使う。中身は本人だけが読める
  const key = path.join(dir, "deploy_key");
  assert.equal(fs.readFileSync(key, "utf8"), "dummy-key\n");
  assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  assert.match(log, new RegExp(`^SSH=ssh -i ${key} -o IdentitiesOnly=yes .*StrictHostKeyChecking=yes$`, "m"));
  assert.match(log, new RegExp(`^CORE=ssh -i ${key} `, "m"));
});
