// 名乗り（User-Agent）をやめたことのテスト（npm test）。事業者サイトには繋がない（fetch を差し替える）。
// 2026-12-06 本人「何も名乗らないで欲しい」「名乗っているところは全部止める。名乗らなくてもできる方法を探す」。
//   ・送るときに User-Agent を付けない（Node の既定のまま。ブラウザのふりもしない）
//   ・robots.txt は、前に名乗っていた PitPortResearchBot あての決まりにも従う（名乗りをやめて前の名前あての禁止をすり抜けない）
//   ・それまで断られていた社（タイムズ・名鉄協商）は paused.json で止める（取れるようになっても、断りが解けたのか
//     名乗りを変えてすり抜けたのか見分けられないため、許可が出るまで送らない）。2026-12-07 本人「許可は取れた」で2社とも再開
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { politeFetch, fetchOnceIgnoringRobots, _resetRobotsCache } from "../src/polite-fetch.js";
import { runCrawl, ROOT } from "./run-crawl.js";

config.minDelayMs = 0;

/** 差し替えた fetch。呼ばれた URL と送った見出し（headers）を控える */
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, headers: opts?.headers ?? {} });
    const r = routes[u] ?? (u.endsWith("/robots.txt") ? { status: 404 } : { status: 200, body: "<html>ok</html>" });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body ?? "",
      headers: { get: (k) => (k.toLowerCase() === "location" ? r.location ?? null : null) } };
  };
  return calls;
}
const headerNames = (h) => (h instanceof Headers ? [...h.keys()] : Array.isArray(h) ? h.map(([k]) => k) : Object.keys(h)).map((k) => k.toLowerCase());

test("名乗らない: robots.txt にも本ページにも、転送先にも User-Agent を付けない", async () => {
  _resetRobotsCache();
  const O = "https://example.test";
  const calls = stubFetch({ [`${O}/a`]: { status: 302, location: `${O}/b` }, [`${O}/b`]: { status: 200, body: "<html>b</html>" } });
  const res = await politeFetch(`${O}/a`);
  assert.equal(res.ok, true);
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`, `${O}/a`, `${O}/b`]);
  for (const c of calls) assert.ok(!headerNames(c.headers).includes("user-agent"), `${c.url} に User-Agent を付けていた`);
});

test("名乗らない: 入口を1回だけ見るとき（robots.txt が 403 の社のメンテナンスの確かめ）も User-Agent を付けない", async () => {
  _resetRobotsCache();
  const calls = stubFetch({});
  await fetchOnceIgnoringRobots("https://example.test/");
  assert.equal(calls.length, 1);
  assert.ok(!headerNames(calls[0].headers).includes("user-agent"));
});

test("robots.txt: 前の名前（PitPortResearchBot）あての禁止には、名乗りをやめたあとも従う（「*」が許していても取りに行かない）", async () => {
  _resetRobotsCache();
  const O = "https://example.test";
  const calls = stubFetch({ [`${O}/robots.txt`]: { status: 200, body: "User-agent: *\nAllow: /\n\nUser-agent: PitPortResearchBot\nDisallow: /\n" } });
  const res = await politeFetch(`${O}/lots/1`);
  assert.equal(res.ok, false);
  assert.ok(res.skippedReason, "robots.txt で見送った理由が入る");
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`]);
});

test("robots.txt: いま送っている Node の既定（node）あての禁止にも従う", async () => {
  _resetRobotsCache();
  const O = "https://example.test";
  const calls = stubFetch({ [`${O}/robots.txt`]: { status: 200, body: "User-agent: node\nDisallow: /lots/\n\nUser-agent: *\nAllow: /\n" } });
  const res = await politeFetch(`${O}/lots/1`);
  assert.equal(res.ok, false);
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`]);
});

test("robots.txt: 前の名前あての決まりが無い社は、これまでどおり「*」に従う（許されたページは取る）", async () => {
  _resetRobotsCache();
  const O = "https://example.test";
  const calls = stubFetch({ [`${O}/robots.txt`]: { status: 200, body: "User-agent: *\nDisallow: /private/\n\nUser-agent: OtherBot\nDisallow: /\n" } });
  const res = await politeFetch(`${O}/lots/1`);
  assert.equal(res.ok, true);
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`, `${O}/lots/1`]);
});

test("paused.json の社には一覧も詳細も robots.txt も取りに行かず、health は ok:false の「停止中」（kind は paused）", () => {
  const { calls, health } = runCrawl({ env: { CRAWL_ONLY: "times,mkp" },
    // 前の一覧と状態がある（＝止めていなければ詳細を取りに行く）ときでも、1回も呼ばない
    files: {
      "paused.json": JSON.stringify({ _説明: "テスト", times: "テストで止める（タイムズ）", mkp: "テストで止める（名鉄協商）" }),
      "data/times-park-urls.txt": "https://times-info.net/P13-tokyo/C101/park-detail-BUK0000001/\n",
      "data/times-park-urls.txt.fetched": new Date().toISOString(),
      "data/mkp-ids.txt": "1\n", "data/mkp-ids.txt.fetched": new Date().toISOString(),
    } });
  assert.deepEqual(calls, []);
  assert.deepEqual(health.map((t) => [t.op, t.label, t.ok, t.n, t.kind]), [
    ["times", "タイムズ", false, 0, "paused"],
    ["mkp", "名鉄協商", false, 0, "paused"],
  ]);
  assert.equal(health[0].reason, "停止中: テストで止める（タイムズ）");
  assert.equal(health[1].reason, "停止中: テストで止める（名鉄協商）");
});

test("paused.json が読めない（JSON でない）ときは巡回を始めず、どこにも送らない", () => {
  const { calls } = runCrawl({ env: { CRAWL_ONLY: "times,mkp" }, status: 1, files: { "paused.json": "{ times: これは JSON ではない" } });
  assert.deepEqual(calls, []);
});

test("リポジトリの paused.json: タイムズ・名鉄協商・JQパークスは許可が取れたので再開（訳は _説明 に残す）", () => {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "paused.json"), "utf8"));
  // 2026-12-06 に止めたタイムズ・名鉄協商は 2026-12-07 本人「許可は取れた」、
  // 2026-12-07 に止めた JQパークスは 2026-12-10 本人「3件ともクラウドランで問題ないことを確認取れた」で外した
  for (const op of ["times", "mkp", "jqparks"]) assert.equal(j[op], undefined, `${op} は再開している`);
  assert.match(j._説明, /2026-12-07 本人「許可は取れた」/);
  assert.match(j._説明, /2026-12-10 本人「3件ともクラウドランで問題ないことを確認取れた」/);
});
