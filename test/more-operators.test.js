// 2026-11-27 本人「作れるものは全部作って」で足した8社の読み方。見本（test/fixtures/more/）は 2026-11-27 に東京から取った
// 本物のページから、読む所だけを残したもの。fetch は test/run-crawl.js で差し替える（事業者サイトには繋がない）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { runCrawl } from "./run-crawl.js";
import { tidyFee, feeFromLines, linesOf, latLngOf, scopeOf } from "../src/fee-rows.js";
import { parseCoinparkDetail, parseCoinparkSitemap, parsePostSitemaps, SITEMAP_INDEX } from "../src/coinpark.js";
import { parseParkjapanList, parseParkjapanDetail, LIST_URL as PJ_LIST, detailUrl as pjUrl } from "../src/parkjapan.js";
import { parseFruitDetail, parseFruitSitemap, SITEMAP_URL as FRUIT_SM, detailUrl as fruitUrl } from "../src/fruitpark.js";
import { parseIzumiDetail, SITEMAP_URL as IZUMI_SM } from "../src/izumipark.js";
import { parseTobuDetail, parseTobuSitemap, SITEMAP_URL as TOBU_SM, detailUrl as tobuUrl } from "../src/tobupark.js";
import { parseYoursDetail, parseYoursList, listUrl as yoursList, detailUrl as yoursUrl } from "../src/yourspark.js";
import { parseKeiseiDetail, parseKeiseiSitemap, SITEMAP_URL as KEISEI_SM } from "../src/keiseipark.js";
import { parsePark1stDetail, parseIndex, parseAreaList, INDEX_URL as P1_INDEX } from "../src/park1st.js";

const fx = (n) => fs.readFileSync(new URL(`./fixtures/more/${n}`, import.meta.url), "utf8");
const units = (r) => r.unitCharges.map((u) => `${u.scope} ${u.timeRange} ${u.perMinutes}分${u.amountYen}`);
const maxes = (r) => r.maxFees.map((m) => `${m.scope} ${m.condition}=${m.amountYen}`);
const head = (r) => [r.operator, r.parkId, r.name, r.address, r.lat, r.lng, r.capacity];

test("料金の文の寄せ方: 金額が先・「翌」・「以降N分毎」・「8-19時」・行だけの曜日の区分・「最大」の入った行", () => {
  assert.equal(tidyFee("8:00～20:00 200円/30分"), "8:00~20:00 30分200円");
  assert.equal(tidyFee("夜時間(18:00～翌8:00）最大料金300円"), "夜時間(18:00~8:00)最大料金300円");
  assert.equal(tidyFee("最初の60分 400円 以降30分毎 200円"), "60分400円 30分 200円");
  assert.equal(tidyFee("昼間（8-19時）"), "昼間(8:00-19:00)");
  assert.equal(tidyFee("24時間最大 900円"), "24時間最大 900円");   // 「24時間」は時間帯にしない
  assert.equal(scopeOf("【月～金】"), "月~金");
  assert.equal(scopeOf("日 祝"), "日祝");
  const r = feeFromLines(linesOf("月-金<br />8:00～22:00 200円/30分<br /><span>最大料金5時間1,000円</span><br />土日祝<br />8:00～22:00 200円/20分"));
  assert.deepEqual(units(r), ["月~金 8:00-22:00 30分200", "土日祝 8:00-22:00 20分200"]);
  assert.deepEqual(maxes(r), ["月~金 最大料金5時間=1000"]);   // 「5時間1,000円」を5時間ごとの単価と読まない
  assert.deepEqual(latLngOf('<iframe src="https://maps.google.co.jp/maps?ll=35.6,139.7&amp;q=35.6,139.7">'), { lat: 35.6, lng: 139.7 });
  assert.deepEqual(latLngOf('<iframe src="https://maps.google.co.jp/maps?ll=,&amp;q=,">'), { lat: null, lng: null });
});

test("コインパーク: 管理番号・名前・住所・本文の地図の位置（左の一覧の位置ではない）・車の台数・曜日ごとの料金", () => {
  const a = parseCoinparkDetail(fx("coinpark-a3635.html"), { url: "https://www.coinpark.info/x/" });
  assert.deepEqual(head(a), ["coinpark", "A-3635", "コインパーク西片2丁目", "東京都文京区西片2-11-9隣", 35.715597877068, 139.75636922331, 5]);
  assert.deepEqual(units(a), ["全日 0:00-24:00 20分200"]);
  assert.deepEqual(maxes(a), ["全日 駐車後24時間毎=1700", "全日 18:00-7:00 最大=400"]);
  const b = parseCoinparkDetail(fx("coinpark-b3612.html"), { url: "https://www.coinpark.info/y/" });
  assert.equal(b.name, "AURA PARKING本所4丁目第2");
  assert.deepEqual(maxes(b), ["月~土 8:00-18:00 最大=1700", "月~土 18:00-8:00 最大=300", "日祝 8:00-18:00 最大=1300", "日祝 18:00-8:00 最大=300"]);
  // sitemap: 物件ページ（1つの部分の URL）だけ
  assert.deepEqual(parsePostSitemaps("<sitemapindex><sitemap><loc>https://www.coinpark.info/wp-sitemap-posts-post-1.xml</loc></sitemap><sitemap><loc>https://www.coinpark.info/wp-sitemap-posts-page-1.xml</loc></sitemap></sitemapindex>"),
    ["https://www.coinpark.info/wp-sitemap-posts-post-1.xml"]);
  assert.deepEqual(parseCoinparkSitemap("<urlset><url><loc>https://www.coinpark.info/%e3%81%82/</loc></url><url><loc>https://www.coinpark.info/parking/tokyo/</loc></url></urlset>"),
    ["https://www.coinpark.info/%e3%81%82/"]);
});

test("パークジャパン: 位置は一覧の地図から・詳細は「月-金」「土日祝」の区分と最大料金", () => {
  const list = parseParkjapanList(fx("parkjapan-list.html"));
  assert.ok(list.length >= 3);
  assert.ok(list.every((x) => /^\d{7}$/.test(x.id)));
  assert.ok(list.filter((x) => x.lat).every((x) => x.lat > 30 && x.lng > 130));
  const r = parseParkjapanDetail(fx("parkjapan-1001532.html"), { id: "1001532", listMeta: { lat: 35.0015, lng: 135.7663 } });
  assert.deepEqual(head(r), ["parkjapan", "1001532", "パークジャパン 京都下京丸屋町第1", "京都府京都市下京区丸屋町429", 35.0015, 135.7663, 3]);
  assert.deepEqual(units(r), ["月~金 8:00-22:00 30分200", "月~金 22:00-8:00 60分100", "土日祝 8:00-22:00 20分200", "土日祝 22:00-8:00 60分100"]);
  assert.deepEqual(maxes(r), ["月~金 22:00-8:00 最大=400", "月~金 最大料金5時間=1000", "土日祝 22:00-8:00 最大=400", "土日祝 最大料金5時間=1200"]);
  assert.equal(r.sourceUrl, "https://www.parkjapan.com/search/parkinginfo1_1001532.html");   // parkinginfo_… は 404
  const s = parseParkjapanDetail(fx("parkjapan-1000021.html"), { id: "1000021" });
  assert.deepEqual([units(s), maxes(s)], [["全日 全日 30分200"], ["全日 20:00-8:00 最大=300", "全日 最大料金24時間=1200"]]);
});

// 2026-12-05 見直し: 地図の一覧に載っているのに、詳しいページが相手先の警告だけの空のページ（825件中31件・いつも同じ 8,477バイト）。
// 「名前が読めない」として毎回取り直し、取りに行った日だけ進めていた。掲載が止まった物件として寝かせる
const PJ_EMPTY = `<html><head><title>時間貸駐車場(コインパーキング)</title></head><body>
<br />
<b>Warning</b>:  Undefined variable $v_parkname in <b>.../search/parkinginfo.php</b> on line <b>7</b><br />
<div class="footer">本社 東京都…</div>
<br />
<b>Warning</b>:  Undefined variable $v_parkname in <b>.../search/parkinginfo.php</b> on line <b>41</b><br />
</body></html>`;

test("パークジャパン: 中身が空のページ（Undefined variable $v_parkname だけ）は名前の読めない物件にせず、寝かせる", () => {
  const r = parseParkjapanDetail(PJ_EMPTY, { id: "1000894" });
  assert.equal(r.skip, "物件の中身が空のページ（掲載が止まっている）");
  assert.equal(r.name, null);
  // 警告が無いだけの、名前の読めないページは今までどおり（寝かせない。ページの作りの変更に気づけるように）
  assert.equal(parseParkjapanDetail("<html><body><p>x</p></body></html>", { id: "1" }).skip, undefined);
  // 名前の読めるページに同じ警告が混じっていても寝かせない
  assert.equal(parseParkjapanDetail(fx("parkjapan-1000021.html").replace("</body>", "Undefined variable $v_parkname</body>"), { id: "1000021" }).skip, undefined);

  // 通しの巡回: 空のページの物件は閉鎖と同じ印（GONE）で寝かせ、記録も「名前が読めない」も出さない
  const pjIds = parseParkjapanList(fx("parkjapan-list.html")).map((x) => x.id);
  const [emptyId, ...rest] = pjIds;
  const ok = (body) => ({ status: 200, body });
  const routes = { [PJ_LIST]: ok(fx("parkjapan-list.html")), [pjUrl(emptyId)]: ok(PJ_EMPTY),
    ...Object.fromEntries(rest.map((id) => [pjUrl(id), ok(fx("parkjapan-1000021.html"))])) };
  const run = runCrawl({ env: { CRAWL_ONLY: "parkjapan", ROLLING_PER_RUN: "10" }, routes });
  const h = run.health.find((x) => x.op === "parkjapan");
  assert.deepEqual([h.ok, h.n, h.noName], [true, rest.length, 0], h.reason);
  const state = JSON.parse(fs.readFileSync(`${run.dir}/data/parkjapan-crawl-state.json`, "utf8"));
  assert.match(String(state[emptyId]), /^GONE\|/);
  assert.ok(!run.rows.some((x) => x.parkId === emptyId));
});

test("フルーツパーク: 1行に2つの組・昼間最大は同じ行の時間帯・年末年始などの特別な日は読まない", () => {
  const r = parseFruitDetail(fx("fruitpark-parking.html"), { id: "parking" });
  assert.deepEqual(head(r), ["fruitpark", "parking", "フルーツパーク京都神明町", "京都市上京区御前通今出川上る三丁目神明町", 35.0344650018101, 135.73590589750907, 2]);
  assert.deepEqual(units(r), ["全日 8:00-19:00 60分220", "全日 19:00-8:00 60分110"]);
  assert.deepEqual(maxes(r), ["全日 8:00-19:00 最大=550", "全日 19:00-8:00 最大=220"]);
  const s = parseFruitDetail(fx("fruitpark-269.html"), { id: "parking-269" });
  assert.deepEqual(units(s), ["平日 8:00-20:00 30分200", "土日祝 8:00-20:00 30分300", "全日 20:00-8:00 60分100"]);
  assert.deepEqual(maxes(s), ["平日 12時間ごと最大=600"]);
  assert.deepEqual(parseFruitSitemap("<urlset><url><loc>https://www.fruit-parking.jp/coin/parking-2</loc></url><url><loc>https://www.fruit-parking.jp/coin/541</loc></url><url><loc>https://www.fruit-parking.jp/maps</loc></url></urlset>"),
    ["parking-2", "541"]);
});

test("いずみパーキング: 時間料金と打切りの欄・月極の物件は記録しない", () => {
  const url = "https://ssparking.co.jp/detail/%e3%81%84%e3%81%9a%e3%81%bf/";
  const r = parseIzumiDetail(fx("izumi-fujigaoka3.html"), { url });
  assert.deepEqual(head(r), ["izumipark", "いずみ", "いずみパーキング藤が丘第3", "名古屋市名東区藤見が丘63", 35.18125006166661, 137.02212474308396, 4]);
  assert.deepEqual(units(r), ["全日 全日 30分200"]);
  assert.deepEqual(maxes(r), ["全日 24時間打切り 最大=700", "全日 18:00-9:00 最大=400"]);
  assert.match(parseIzumiDetail(fx("izumi-septon.html"), { url }).skip, /月極/);
});

test("TOBU PARK: 金額が先の書き方・月極だけと駐輪場は記録しない", () => {
  const r = parseTobuDetail(fx("tobu-2232.html"), { id: "2232" });
  assert.deepEqual(head(r), ["tobupark", "2232", "TOBU PARK小金井本町住宅駐車場", "東京都小金井市本町4‐8‐15", 35.70814567636, 139.50198396561, 5]);
  assert.deepEqual(units(r), ["全日 8:00-20:00 30分200", "全日 20:00-8:00 60分100"]);
  assert.deepEqual(maxes(r), ["全日 24時間最大=900", "全日 20:00-8:00 最大=400"]);
  assert.match(parseTobuDetail(fx("tobu-863.html"), { id: "863" }).skip, /月極/);
  assert.match(parseTobuDetail(fx("tobu-1084.html"), { id: "1084" }).skip, /駐輪場/);
  assert.deepEqual(parseTobuSitemap(`<urlset><url><loc><![CDATA[https://www.tobu-re-parking.jp/parking/1084.html]]></loc></url><url><loc><![CDATA[https://www.tobu-re-parking.jp/parking/867.html]]></loc></url></urlset>`), ["867", "1084"]);
});

test("ユアーズパーキング: 名前に社名を付ける・料金は最初の空行まで・地図の埋め込みの位置", () => {
  const r = parseYoursDetail(fx("yours-438.html"), { id: "438" });
  assert.deepEqual(head(r), ["yourspark", "438", "ユアーズ・パーキング茅ヶ崎第2", "神奈川県茅ヶ崎市本宿町1-42", 35.33913898064324, 139.43432885323588, 6]);
  assert.deepEqual(units(r), ["全日 全日 30分200"]);
  assert.deepEqual(maxes(r), ["全日 24時間最大料金=600", "全日 18:00-8:00 最大=300"]);
  const l = parseYoursList(fx("yours-list.html"));
  assert.deepEqual([l.ids.slice(0, 2), l.lastPage], [["438", "437"], 13]);
});

test("京成パーク: 時間帯ごとの単価と「最大料金（繰り返し適用）」の欄・地図が My Maps のときは位置なし", () => {
  const url = "https://www.keisei-park.com/car/carhourly/carhourly-chiba/narashino/carhourly-narashino02.html";
  const r = parseKeiseiDetail(fx("keisei-narashino02.html"), { url });
  assert.deepEqual(head(r), ["keiseipark", "carhourly-narashino02", "京成パーク津田沼7丁目", "千葉県習志野市津田沼7丁目2-14", 35.678905799999995, 140.01810519999998, 6]);
  assert.deepEqual(units(r), ["全日 8:00-20:00 30分200", "全日 20:00-8:00 60分100"]);
  assert.deepEqual(maxes(r), ["全日 24時間最大=900", "全日 20:00-8:00 最大=300"]);
  const m = parseKeiseiDetail(fx("keisei-matsudo14.html"), { url });
  assert.deepEqual([m.name, m.lat, m.lng, m.capacity], ["エスピーパーク五香", null, null, 13]);
  assert.deepEqual(parseKeiseiSitemap(`<urlset><url><loc>${url}</loc></url>
    <url><loc>https://www.keisei-park.com/motorbike/motorhourly/motorhourly-chiba/funabashi/carhourly-funabashi05.html</loc></url>
    <url><loc>https://www.keisei-park.com/car/carmonthly/carmonthly-tokyo/taito/carhourly-toito04.html</loc></url>
    <url><loc>https://www.keisei-park.com/car/carhourly/carhourly-chiba/yachiyo/</loc></url></urlset>`), [url]);
});

test("Park1st.: 見出しの行と値の行の組・定期券は読まない・「最初の60分」「以降30分毎」", () => {
  const url = "https://park1st.jp/system/Parkings/detail/79/1/1/%E5%A4%A7%E9%98%AA%E5%BA%9C/x/y";
  const r = parsePark1stDetail(fx("park1st-79.html"), { url });
  assert.deepEqual(head(r), ["park1st", "79", "野田阪神ウイステ駐車場", "大阪府大阪市福島区海老江1の1の23", 34.69521, 135.47581, 560]);
  assert.deepEqual(units(r), ["全日 全日 60分400", "全日 全日 30分200"]);
  assert.deepEqual(maxes(r), ["全日 当日最大=1000"]);
  assert.equal(parseIndex(fx("park1st-index.html")).length, 3);
  assert.equal(parseAreaList(fx("park1st-list.html")).length, 1);
});

test("通しの巡回: 8社とも一覧から物件ページを読み、記録しない物件（月極・駐輪場）は skip（相手先には繋がない）", () => {
  const cpUrl = "https://www.coinpark.info/%e3%81%82/", izUrl = "https://ssparking.co.jp/detail/%e3%81%84/";
  const ksUrl = "https://www.keisei-park.com/car/carhourly/carhourly-chiba/narashino/carhourly-narashino02.html";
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
    [TOBU_SM]: ok(`<urlset><url><loc><![CDATA[${tobuUrl("2232")}]]></loc></url><url><loc><![CDATA[${tobuUrl("863")}]]></loc></url></urlset>`),
    [tobuUrl("2232")]: ok(fx("tobu-2232.html")), [tobuUrl("863")]: ok(fx("tobu-863.html")),
    [FRUIT_SM]: ok(`<urlset><url><loc>${fruitUrl("parking")}</loc></url></urlset>`), [fruitUrl("parking")]: ok(fx("fruitpark-parking.html")),
    [IZUMI_SM]: ok(`<urlset><url><loc>${izUrl}</loc></url></urlset>`), [izUrl]: ok(fx("izumi-fujigaoka3.html")),
    [yoursList(0)]: ok(`<a href="./case_detail438.html">x</a>`), [yoursUrl("438")]: ok(fx("yours-438.html")),
    [KEISEI_SM]: ok(`<urlset><url><loc>${ksUrl}</loc></url></urlset>`), [ksUrl]: ok(fx("keisei-narashino02.html")),
    [P1_INDEX]: ok(fx("park1st-index.html")), [p1Area]: ok(fx("park1st-list.html")), [p1Url]: ok(fx("park1st-79.html")),
  };
  for (const a of parseIndex(fx("park1st-index.html")).slice(1)) routes[a] = ok("<p>なし</p>");
  const ops = "coinpark,parkjapan,tobupark,fruitpark,izumipark,yourspark,keiseipark,park1st";
  const r = runCrawl({ env: { CRAWL_ONLY: ops, ROLLING_PER_RUN: "10" }, routes });
  const byOp = Object.fromEntries(r.health.map((h) => [h.op, h]));
  for (const op of ops.split(",")) assert.equal(byOp[op]?.ok, true, `${op}: ${byOp[op]?.reason}`);
  assert.deepEqual(ops.split(",").map((op) => byOp[op].n), [1, pjIds.length, 1, 1, 1, 1, 1, 1]);   // TOBU の月極（863）は記録しない
  const ops2 = [...new Set(r.rows.map((x) => x.operator))].sort();
  assert.deepEqual(ops2, ops.split(",").sort());
  assert.ok(r.rows.every((x) => x.name && (x.unitCharges.length || x.maxFees.length)));
  // パークジャパンの位置は一覧の地図から詳細の記録に渡る
  assert.ok(r.rows.filter((x) => x.operator === "parkjapan").some((x) => x.lat > 30 && x.lng > 130));
});

// 2026-11-28 東京から取った初回で見つかった読み違い（本人「東京からとって」のあとの点検）
test("パークジャパン: 金額が文字の飾りの区切りをまたいでいても（「最大料金3</span><span>00円」）0円と読まない", () => {
  const a = parseParkjapanDetail(fx("parkjapan-1000604.html"), { id: "1000604" });
  assert.deepEqual(maxes(a), ["全日 20:00-8:00 最大=300", "全日 最大料金24時間=550"]);
  const b = parseParkjapanDetail(fx("parkjapan-1001314.html"), { id: "1001314" });
  assert.deepEqual(units(b), ["全日 8:00-20:00 20分200", "全日 20:00-8:00 60分100"]);
  assert.deepEqual(maxes(b), ["全日 20:00-8:00 最大=300", "全日 最大料金24時間=800", "全日 最大料金24時間=700"]);   // 車室で違う24時間最大は両方
  // 時刻の後ろの区切りは詰めない（「8:00</span><span>200円」を 8:00200円 にしない）
  assert.deepEqual(linesOf("<span>8:00～20:00</span><span>200円/60分</span><br><span>最大料金3</span><span style=\"x\">00円</span>"),
    ["8:00~20:00 200円/60分", "最大料金300円"]);
});

// 2026-11-29 東京からの2回目で見つかった読み違い（区切りが桁の「,」の前にある・全角の「－」の曜日見出し）
test("パークジャパン: 「24時間2</span><span>,000円」を0円と読まない。「月－土」を曜日の区分として読む", () => {
  const a = parseParkjapanDetail(fx("parkjapan-1000129.html"), { id: "1000129" });
  assert.deepEqual(maxes(a), ["全日 22:00-8:00 最大=500", "全日 最大料金 24時間=2000"]);
  const b = parseParkjapanDetail(fx("parkjapan-1001315.html"), { id: "1001315" });
  assert.deepEqual(units(b), ["月~土 8:00-20:00 20分220", "月~土 20:00-8:00 60分110", "日祝 8:00-20:00 20分220", "日祝 20:00-8:00 60分110"]);
  assert.deepEqual(maxes(b), ["月~土 20:00-8:00 最大=400", "月~土 最大料金 24時間=2000", "日祝 20:00-8:00 最大=400", "日祝 最大料金 24時間=1400"]);
  // 「,」の後ろに区切りがある形も詰める。時刻の後ろは今まで通り詰めない
  assert.deepEqual(linesOf("最大料金24時間2,</span><span>000円<br>20:00</span><span>,400円"), ["最大料金24時間2,000円", "20:00 ,400円"]);
});

// 2026-11-29 東京からの3回目でも0円のままだった4件（金額が3つ以上に分かれる・「円」だけ別の飾り・桁の区切りが「.」）
test("パークジャパン: 金額が3つ以上に分かれていても（「3</span><span>00</span><span>円」）、桁の区切りが「.」でも（「1.200円」）正しく読む", () => {
  const a = parseParkjapanDetail(fx("parkjapan-1001546.html"), { id: "1001546" });
  assert.deepEqual(maxes(a), ["月~土 20:00-8:00 最大=300", "月~土 最大料金24時間=1300", "日祝 20:00-8:00 最大=300", "日祝 最大料金24時間=1000"]);
  const b = parseParkjapanDetail(fx("parkjapan-1001478.html"), { id: "1001478" });
  assert.deepEqual(maxes(b), ["全日 8:00-20:00 最大=600", "全日 8:00-20:00 最大=500", "全日 20:00-8:00 最大=300"]);
  const c = parseParkjapanDetail(fx("parkjapan-1001123.html"), { id: "1001123" });
  assert.deepEqual(maxes(c), ["全日 8:00-20:00 最大=1200", "全日 8:00-20:00 最大=1000", "全日 20:00-8:00 最大=400"]);
  const d = parseParkjapanDetail(fx("parkjapan-1001257.html"), { id: "1001257" });
  assert.deepEqual(maxes(d), ["全日 20:00-8:00 最大=400", "全日 最大料金24時間=900", "全日 最大料金24時間=800"]);
  // 0円の最大料金は1つも無い
  for (const r of [a, b, c, d]) assert.ok(!r.maxFees.some((m) => m.amountYen === 0));
  // 空白をはさむ別々の語は詰めない（5300円 と読まない）。小数（1.5時間）は桁の区切りにしない
  assert.deepEqual(linesOf("№5 <span>300円</span><br>1.5時間 <b>1.000</b>円<br>最大料金1,300</span><span>円"), ["№5 300円", "1.5時間 1,000円", "最大料金1,300円"]);
});

test("Park1st.: 月極の段（月額・保証金）は読まない。保証金を最大料金にしない", () => {
  const a = parsePark1stDetail(fx("park1st-125.html"), { url: "https://park1st.jp/system/Parkings/detail/125/1/1/x/y/z" });
  assert.deepEqual(units(a), ["全日 8:00-21:00 60分200", "全日 21:00-8:00 60分100"]);
  assert.deepEqual(maxes(a), ["全日 12時間毎最大=800"]);
  const b = parsePark1stDetail(fx("park1st-84.html"), { url: "https://park1st.jp/system/Parkings/detail/84/1/1/x/y/z" });
  assert.deepEqual(maxes(b), ["全日 当日最大=1000"]);
  assert.ok(![...a.maxFees, ...b.maxFees].some((m) => m.amountYen >= 10000));
});

// 2026-12-05 見直し: 使い回した接続を相手が先に閉じていた（UND_ERR_SOCKET）ときは、間をあけて1回だけ送り直す。
// SANパークは1回250件のうち最大16件がこれで取れず、次の回の取り直しに回っていた
test("接続が相手に閉じられた（UND_ERR_SOCKET）ページは1回だけ送り直す。ほかの通信の失敗は送り直さない", () => {
  const pjIds = parseParkjapanList(fx("parkjapan-list.html")).map((x) => x.id);
  const [a, b, ...rest] = pjIds;
  const ok = (body) => ({ status: 200, body });
  const page = ok(fx("parkjapan-1000021.html"));
  const routes = { [PJ_LIST]: ok(fx("parkjapan-list.html")), ...Object.fromEntries(rest.map((id) => [pjUrl(id), page])),
    [pjUrl(a)]: [{ throw: "UND_ERR_SOCKET" }, page],          // 1回目だけ切れる → 送り直して取れる
    [pjUrl(b)]: [{ throw: "ECONNRESET" }, page] };            // 送り直さない（次の回に取り直す）
  const r = runCrawl({ env: { CRAWL_ONLY: "parkjapan", ROLLING_PER_RUN: "10" }, routes });
  const n = (u) => r.calls.filter((x) => x === u).length;
  assert.deepEqual([n(pjUrl(a)), n(pjUrl(b))], [2, 1]);
  assert.ok(r.rows.some((x) => x.parkId === a));
  assert.ok(!r.rows.some((x) => x.parkId === b));
  const h = r.health.find((x) => x.op === "parkjapan");
  assert.deepEqual([h.n, h.statusCounts?.network], [rest.length + 1, 1]);
});
