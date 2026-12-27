"use strict";
// 予測は PC 版と同じ計算（keiba/serve.py）の結果。この画面は暗号を解いて並べるだけで、判定も回収率も計算し直さない。

const REPO = "hybs02/keiba", BRANCH = "data", FILE = "view.enc";
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const RAW = LOCAL ? FILE : `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${FILE}`;
const API = LOCAL ? FILE : `https://api.github.com/repos/${REPO}/contents/${FILE}?ref=${BRANCH}`;
const $ = (s) => document.querySelector(s);
const store = {
  get(k) { try { return localStorage.getItem("keiba." + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("keiba." + k, v); } catch { /* 保存できない設定でも読むだけなら動く */ } },
};

let V = null, KEY = "", busy = false;
const sel = { view: "races", day: "", track: "", race: "" };

// ---------------------------------------------------------------- 文字と時刻
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const none = (x) => x === null || x === undefined;
const pct = (x, d = 0) => (none(x) ? "–" : (x * 100).toFixed(d) + "%");
const num = (x) => (none(x) ? "–" : x.toLocaleString("ja-JP"));
const span = (m) => (m && !none(m.lo) ? `${pct(m.lo)}〜${pct(m.hi)}` : "–");
const dates = (p) => p.map((x) => x.replace(/-0?/g, "/")).join("〜");
const isGo = (b) => b.verdict === "候補";

function ago(iso) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "たった今";
  if (m < 60) return m + "分前";
  return m < 1440 ? Math.floor(m / 60) + "時間前" : Math.floor(m / 1440) + "日前";
}
function today() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}
const statusOf = (r) => (r.status === "発走前" && Date.now() >= new Date(r.start).getTime() ? "結果待ち" : r.status);
function dayName(d) {
  const t = new Date(d + "T00:00:00"), gap = Math.round((t - new Date(today() + "T00:00:00")) / 86400000);
  return `${{ "-1": "昨日 ", 0: "今日 ", 1: "明日 " }[gap] || ""}${t.getMonth() + 1}/${t.getDate()}（${"日月火水木金土"[t.getDay()]}）`;
}

// ---------------------------------------------------------------- 知らせ
let toastTimer = 0;
function toast(msg) {
  $("#toast").textContent = msg;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 3000);
}
function showError(msg) { $("#err").textContent = msg; $("#err").hidden = !msg; }
window.addEventListener("error", (e) => showError("画面のエラー: " + e.message));
window.addEventListener("unhandledrejection", (e) => showError("画面のエラー: " + e.reason));

// ---------------------------------------------------------------- 鍵と読み込み
const CACHE = "keiba-v1", MAGIC = "KBA1";
const cleanKey = (t) => { const m = String(t || "").trim().match(/(?:#k=|^)([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/); return m ? m[1] : ""; };
const failure = (kind, msg) => Object.assign(new Error(msg), { kind });
const rawKey = (k) => Uint8Array.from(atob(k.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
let KEYS = [];          // 試す鍵。開いたリンクの鍵 → 前に解けた鍵 の順。解けた鍵だけを覚える

function findKeys() {
  const saved = cleanKey(store.get("key")), linked = cleanKey(location.hash);
  KEYS = [...new Set([linked, saved].filter(Boolean))];
  if (!KEYS.length && location.hash.startsWith("#k=")) showError("リンクが途中で切れています。専用リンクを最後まで写して開き直してください");
}

function keep(k) {
  KEY = k; KEYS = [k];
  store.set("key", k);
  // ホーム画面に置くと開いている URL が覚えられる。鍵をいつも URL に残しておく（鍵は # の後ろなので、どこにも送られない）
  if (location.hash !== "#k=" + k) history.replaceState(history.state, "", "#k=" + k);
}

async function openSealed(buf) {
  const b = new Uint8Array(buf), broken = () => failure("broken", "予測のファイルが壊れています。次の更新で直るのを待ってください");
  if (b.length < 40 || String.fromCharCode(...b.slice(0, 4)) !== MAGIC) throw broken();
  for (const k of KEYS) {
    const raw = rawKey(k), label = new TextEncoder().encode("keiba-key-id"), both = new Uint8Array(label.length + raw.length);
    both.set(label); both.set(raw, label.length);
    const tag = new Uint8Array(await crypto.subtle.digest("SHA-256", both)).slice(0, 8);
    if (!tag.every((x, i) => x === b[4 + i])) continue;
    try {
      const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
      const zip = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(12, 24) }, key, b.slice(24));
      const view = await new Response(new Blob([zip]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
      keep(k);
      return view;
    } catch { throw broken(); }
  }
  throw failure("key", "鍵が合いません。専用リンクで開き直してください");
}

// 解けたファイルだけを控えに置く。電波が無い時に開いても、前に読んだ予測を出せる
async function saveCopy(buf) { try { await (await caches.open(CACHE)).put(FILE, new Response(buf)); } catch { /* 控えが無くても動く */ } }
async function readCopy() { try { const r = await caches.match(FILE); return r ? await openSealed(await r.arrayBuffer()) : null; } catch { return null; } }

async function download(manual) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 12000);
  try {
    // ↻ の時は、5分の控えを通らない入口から読む。だめなら普通の入口へ
    let r = manual ? await fetch(API, { cache: "no-store", signal: stop.signal, headers: LOCAL ? {} : { Accept: "application/vnd.github.raw+json" } }).catch(() => null) : null;
    if (!r || !r.ok) r = await fetch(RAW, { cache: "no-store", signal: stop.signal });
    if (!r.ok) throw failure("server", `予測を取れません（${r.status}）`);
    return await r.arrayBuffer();
  } catch (e) {
    if (e.kind) throw e;
    throw failure("net", e.name === "AbortError" ? "時間切れです" : "つながりません");
  } finally { clearTimeout(timer); }
}

async function load(manual) {
  if (busy) { if (manual) toast("読み込んでいます"); return; }
  if (!KEYS.length) { render(); return; }
  busy = true;
  $("#reload").classList.add("is-busy");
  if (!V) render();
  const old = V && V.made;
  try {
    const buf = await download(manual), next = await openSealed(buf);
    if (!V || next.made >= V.made) { V = next; saveCopy(buf); }
    showError("");
    if (manual) toast(V.made === old ? "いまが最新です" : "新しい予測を読みました");
  } catch (e) {
    if (e.kind === "key") { V = null; KEY = ""; KEYS = []; } else if (!V) V = await readCopy();
    showError(e.message + (e.kind === "key" ? "" : V ? "。前に読んだ予測を出しています" : e.kind === "broken" ? "" : "。電波のよい所で右上の ↻ を押してください"));
    if (manual) toast("読めませんでした");
  } finally {
    busy = false;
    $("#reload").classList.remove("is-busy");
    render();
  }
}

// ---------------------------------------------------------------- 予測の一覧
const dayOf = () => V.days.find((d) => d.day === sel.day) || V.days.find((d) => d.races.some((r) => statusOf(r) === "発走前")) || V.days[V.days.length - 1];
const chip = (label, on, data) => `<button type="button" class="pick-chip" aria-pressed="${on}" ${data}>${esc(label)}</button>`;
const racesOf = (d) => d.races.filter((r) => !sel.track || r.track === sel.track);

function resultText(r) {
  const f = r.horses[0].finish;
  return r.status === "取りやめ" ? "–" : r.status === "確定" ? (f ? `${f}着` : "–") : pct(r.horses[0].prob);
}

function raceButton(r, next) {
  const h = r.horses[0], done = r.status === "確定";
  return `<button type="button" class="race-item${next ? " is-next" : ""}${done ? " is-done" : ""}" data-race="${esc(r.id)}">
    <span class="race-when"><b>${esc(r.post)}</b><small>${next ? "次のレース" : esc(statusOf(r))}</small></span>
    <span class="race-what"><small>${esc(r.track)} ${r.no}R　${r.horses.length}頭</small><span class="race-name"><i>◎</i>${h.no} ${esc(h.name)}</span></span>
    <span class="race-num"><b>${resultText(r)}</b><small>${done ? "結果" : r.status === "取りやめ" ? "中止" : "勝つ確率"}</small></span></button>`;
}

function renderRaces() {
  const v = V.verdict;
  const head = `<div class="verdict-box${v.go ? " is-go" : ""}">${v.go
    ? `<strong>黒字の候補が ${v.go} 通りあります</strong><span>過去の成績で、これからの利益を約束するものではありません。</span>`
    : `<strong>黒字を確認できた買い方は、まだありません</strong><span>いちばんましな「${esc(v.name)}」でも、100円あたり${Math.round(v.roi * 100)}円の戻り（${span(v)}）。どの買い目も「見送り」です。</span>`}</div>`;
  const box = $("#view-races");
  if (!V.days.length) { box.innerHTML = head + '<p class="empty-text">開催の予定が見つかりません。</p>'; return; }
  const d = dayOf(), tracks = [...new Set(d.races.map((r) => r.track))];
  if (!tracks.includes(sel.track)) sel.track = "";
  const races = racesOf(d);
  const next = races.find((r) => statusOf(r) === "発走前");
  const left = races.filter((r) => statusOf(r) === "発走前"), past = races.filter((r) => statusOf(r) !== "発走前").reverse();
  const x = [...box.querySelectorAll(".chip-line")].map((e) => e.scrollLeft);
  box.innerHTML = `${head}
    <div class="chip-line" role="group" aria-label="開催日">${V.days.map((k) => chip(dayName(k.day), k === d, `data-day="${k.day}"`)).join("")}</div>
    <div class="chip-line" role="group" aria-label="競馬場">${chip("すべて", !sel.track, 'data-track=""')}${tracks.map((t) => chip(t, t === sel.track, `data-track="${esc(t)}"`)).join("")}</div>
    ${left.length ? `<h2 class="list-head">これから ${left.length}レース</h2><div class="race-list">${left.map((r) => raceButton(r, r === next && d.day === today())).join("")}</div>` : ""}
    ${past.length ? `<h2 class="list-head">終わったレース ${past.length}</h2><div class="race-list">${past.map((r) => raceButton(r, false)).join("")}</div>` : ""}`;
  [...box.querySelectorAll(".chip-line")].forEach((e, i) => { e.scrollLeft = x[i] || 0; });
}

// ---------------------------------------------------------------- 1レース
const MARK = ["◎", "○", "▲", "△"];

function betItem(b) {
  const odds = b.hi && b.hi > b.odds ? `${b.odds.toFixed(1)}〜${b.hi.toFixed(1)}` : b.odds.toFixed(1);
  const m = b.rate, what = m && m.over ? `期待値${m.over.toFixed(1)}超を` : "";
  const rate = !m || m.bets < 1000 ? `実測が足りない${m ? `（${num(m.bets)}点）` : ""}` : `実測 <b>${pct(m.roi)}</b>（${span(m)}）　${what}${num(m.bets)}点買った結果`;
  return `<li class="bet-item"><p class="bet-main"><span class="bet-kind">${esc(b.bet)}</span><b class="bet-combo">${esc(b.combo)}</b><span class="${isGo(b) ? "go-mark" : "stop-mark"}">${esc(b.verdict.split("（")[0])}</span></p>
    <p class="bet-rate">${rate}</p><p class="bet-sub">当たる確率 ${pct(b.prob, b.prob < 0.1 ? 1 : 0)}　オッズ ${odds}　期待値 ${b.ev.toFixed(2)}</p></li>`;
}

function renderRace() {
  const page = $("#race-page");
  let d, r;
  for (const x of V ? V.days : []) for (const y of x.races) if (y.id === sel.race) [d, r] = [x, y];
  document.body.classList.toggle("is-open", !!r);
  page.hidden = !r;
  if (!r) { page.dataset.id = ""; return; }
  const list = racesOf(d).some((x) => x.id === r.id) ? racesOf(d) : d.races, i = list.findIndex((x) => x.id === r.id);
  const done = r.status === "確定", now = statusOf(r), max = r.horses[0].prob || 1;
  const cond = [r.surface, r.dist ? r.dist + "m" : "", r.going ? "馬場 " + r.going : "", r.weather, r.horses.length + "頭"].filter(Boolean).join("　");
  const horses = r.horses.map((h, k) => `<li class="horse-item${h.finish === 1 ? " is-winner" : ""}">
    <span class="horse-mark">${MARK[k] || ""}</span><b class="horse-no">${h.no}</b>
    <span class="horse-name"><b>${esc(h.name)}</b><small>${esc(h.jockey)}${done ? `　${h.finish ? h.finish + "着" : "着順なし"}` : ""}</small></span>
    <span class="horse-prob"><b>${pct(h.prob, 1)}</b><small>${r.placed}着以内 ${pct(h.place)}</small></span>
    <span class="horse-odds"><b>${none(h.odds) ? "–" : h.odds.toFixed(1)}</b><small>${none(h.pop) ? "人気 –" : h.pop + "番人気"}</small></span>
    <span class="prob-track"><span style="width:${(h.prob / max * 100).toFixed(1)}%"></span></span></li>`).join("");
  const more = r.high_n > Math.min(r.high.length, 8) ? `全部で${num(r.high_n)}点あり、券種ごとに上から3点まで、合わせて最大8点を出しています。` : "";
  const bets = r.bets.length ? `<h3>いちばん当たりやすい買い目</h3><p class="hint">「実測」は、その買い方を全レースで続けた時の100円あたりの戻りです。かっこの中は95%の幅。</p><ul class="bet-list">${r.bets.map(betItem).join("")}</ul>
    ${r.high.length ? `<h3>期待値が1.00を超えた買い目</h3><p class="hint">計算の上では得でも、過去に同じ条件で買い続けた結果は「実測」のとおりです。${more}</p><ul class="bet-list">${r.high.slice(0, 8).map(betItem).join("")}</ul>` : ""}`
    : now === "取りやめ" ? "" : `<p class="hint">${now === "発走前" ? "オッズがまだ無いので、AIだけの予測です。買い目と期待値は、当日オッズが出てから表示します。" : "オッズを取れなかったので、AIだけの予測です。買い目は出していません。"}</p>`;
  const pays = r.pay.length ? `<h3>払戻</h3><ul class="pay-list">${r.pay.map((p) => `<li><span>${esc(p.bet)}　${esc(p.combo)}</span><b>${num(p.yen)}円</b></li>`).join("")}</ul>` : "";
  const top = page.dataset.id === r.id && page.querySelector(".page-body") ? page.querySelector(".page-body").scrollTop : 0;
  const nav = (n, t) => { const y = list[n]; return `<button type="button" class="step-button" ${y ? `data-step="${esc(y.id)}"` : "disabled"}>${t}</button>`; };
  page.dataset.id = r.id;
  page.innerHTML = `<header class="page-bar"><button type="button" class="back-button" data-back>‹ 一覧</button><b>${esc(r.track)} ${r.no}R　${esc(r.post)}</b><span class="page-step">${nav(i - 1, "前")}${nav(i + 1, "次")}</span></header>
    <div class="page-body"><h2>${esc(r.name || `${r.track} ${r.no}R`)}</h2><p class="hint">${esc(cond)}</p>
    <p class="hint">${esc(dayName(d.day))}　${esc(now)}　${now === "取りやめ" ? "" : !r.has_odds ? (now === "発走前" ? "オッズはまだありません" : "オッズなし") : now !== "発走前" ? "最後に取れたオッズ" : d.odds_at ? `オッズは ${esc(d.odds_at.slice(11, 16))} 時点` : ""}</p>
    ${now === "取りやめ" ? '<p class="stop-note">このレースは取りやめになりました。下の確率は、中止になる前の予測です。</p>' : ""}
    ${done ? '<p class="hint">最後のオッズで計算し直した予測です。発走前に出した予測の成績は「予測の記録」にあります。</p>' : ""}
    <h3>勝つ確率</h3><ul class="horse-list">${horses}</ul>${bets}${pays}</div>`;
  page.querySelector(".page-body").scrollTop = top;
}

// ---------------------------------------------------------------- 実測と記録
function rateItem(name, m) {
  const X = (v) => Math.max(0, Math.min(100, v / 1.5 * 100));
  return `<li class="rate-item"><p><span>${esc(name)}</span><b>${pct(m.roi, 1)}</b></p>
    <span class="range-plot"><span class="range-even"></span><span class="range-line" style="left:${X(m.lo)}%;width:${X(m.hi) - X(m.lo)}%"></span><span class="range-dot" style="left:${X(m.roi)}%"></span></span>
    <small>${span(m)}　${num(m.bets)}点</small></li>`;
}

function renderProof() {
  const keys = Object.keys(V.bets), a = V.accuracy;
  const now = keys.filter((k) => V.measured[k]).map((k) => `<h3>${V.bets[k]}</h3><ul class="rate-list">${rateItem("当たりやすい1点", V.measured[k].top)}${Object.entries(V.measured[k].ev).filter(([, r]) => r.bets >= 1000).map(([e, r]) => rateItem(`期待値${e}超`, r)).join("")}</ul>`).join("");
  const long = keys.filter((k) => V.long[k]).map((k) => Object.entries(V.long[k]).filter(([e]) => e === "1.0" || e === "1.5").map(([e, r]) => rateItem(`${V.bets[k]}　期待値${e}超`, r)).join("")).join("");
  $("#view-proof").innerHTML = `<h2>回収率（100円あたりの戻り）</h2>
    <p class="hint">買い方を決めた後の期間（${dates(V.period)}）の全レースを、公式の払戻で計算しました。81%なら、100円が81円になって戻る計算です。横線が95%の幅（右端は150%まで）、縦線が100%。幅が丸ごと縦線より右なら黒字と言えます。買った数が1,000点に満たない買い方は、ぶれが大きいので省いています。</p>
    <details class="word-help"><summary>ことばの説明</summary><dl><dt>オッズ</dt><dd>当たった時に戻る倍率。5.6なら100円が560円。</dd><dt>期待値</dt><dd>当たる確率×オッズ。計算の上では1.00を超えると得。</dd><dt>点</dt><dd>買い目の数。1点は100円として計算。</dd><dt>◎○▲△</dt><dd>AIが勝つ確率を高く見た順。</dd><dt>単勝・複勝</dt><dd>1着を当てる・3着以内（7頭以下は2着以内）に入る馬を当てる。</dd><dt>馬連・馬単</dt><dd>1着と2着の2頭を当てる。馬単は順番も。</dd><dt>ワイド</dt><dd>3着以内に入る2頭を当てる。</dd><dt>3連複・3連単</dt><dd>1〜3着の3頭を当てる。3連単は順番も。</dd></dl></details>${now}
    <h2>当てる力</h2><ul class="fact-list">${[["mix", "AI＋オッズ（この画面の予測）"], ["odds", "オッズだけ"], ["ai", "AIだけ"]].map(([k, n]) => `<li><span>${n}</span><b>${pct(a[k].top1, 1)}</b></li>`).join("")}</ul>
    <p class="hint">1位にした馬が勝った割合。${num(a.mix.races)}レース。${Math.abs(a.mix.top1 - a.odds.top1) < 0.01 ? "AIを足しても、オッズだけで選ぶのとほぼ同じです。" : ""}</p>
    <h2>長い期間（${dates(V.long_period)}）</h2>
    <p class="hint">この年代は全馬のオッズが公開されていないため、買うかどうかの判断には人気順からの推定オッズを使いました。払戻は公式の額です。</p><ul class="rate-list">${long}</ul>
    <p class="hint">上の「100円あたりの戻り」は締切後の確定オッズで計算しています。実際に買う時点のオッズはまだ動くので、結果はこれより悪くなることがあります。</p>`;
}

function renderRecord() {
  const r = V.record, any = r.rows.some((x) => x.bets);
  $("#view-record").innerHTML = `<h2>発走前に出した予測の成績</h2>
    <p class="hint">スマホ版が自動で残した発走前の予測を、公式の払戻で採点します。PC版の記録とは別です。馬券は買いません。</p>
    ${any ? `<ul class="fact-list">${r.rows.map((x) => `<li><span>${esc(x.rule)}<small>${num(x.bets)}点　的中 ${pct(x.hit, 1)}　${none(x.lo) ? "幅はまだ出せない" : "95%の幅 " + span(x)}</small></span><b>${pct(x.roi, 1)}</b></li>`).join("")}</ul>`
    : '<p class="empty-text">採点できた記録はまだありません。開催日にたまっていきます。</p>'}
    <p class="hint">結果待ち ${num(r.waiting)}レース　記録した日 ${num(r.days)}日</p>`;
}

// ---------------------------------------------------------------- 全体
function renderFresh() {
  const el = $("#fresh");
  if (!V) { el.textContent = busy ? "読み込み中…" : ""; $("#notes").hidden = true; return; }
  const min = (Date.now() - new Date(V.made).getTime()) / 60000, h = new Date().getHours();
  el.textContent = `${ago(V.made)}の予測`;
  el.classList.toggle("is-old", min > 90 && h >= 10 && h < 21);
  const notes = [...V.notes];
  const gap = Math.round((new Date(today() + "T00:00:00") - new Date(V.today + "T00:00:00")) / 86400000);
  if (gap > 0) notes.unshift(`${gap === 1 ? "昨日" : gap + "日前に"}作った予測です。${gap === 1 && h < 9 ? "今日の分は朝9時ごろまでに出ます" : "自動更新が遅れているか、止まっています"}`);
  $("#notes").textContent = notes.join("　");
  $("#notes").hidden = !notes.length;
}

function render() {
  $("#setup").hidden = !!KEYS.length;
  $("#loading").hidden = !!V || !KEYS.length;
  $("#loading").textContent = busy ? "予測を読み込んでいます…" : "まだ予測を読めていません。右上の ↻ を押してください。";
  $(".tab-bar").hidden = !V;
  $("#reload").hidden = !KEYS.length;
  renderFresh();
  for (const v of ["races", "proof", "record"]) $("#view-" + v).hidden = !V || sel.view !== v;
  document.querySelectorAll(".tab-bar button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === sel.view));
  if (V) ({ races: renderRaces, proof: renderProof, record: renderRecord })[sel.view]();
  renderRace();
}

const closeRace = () => { if (history.state && history.state.race) history.back(); else { sel.race = ""; renderRace(); } };
window.addEventListener("popstate", (e) => { sel.race = (e.state && e.state.race) || ""; if (V) renderRace(); });
window.addEventListener("hashchange", () => { const k = cleanKey(location.hash); if (k && k !== KEY) { findKeys(); load(); } });
const saveInput = () => {
  const k = cleanKey($("#key-input").value);
  if (!k) { showError("リンクか鍵の形が違います。末尾まで写せているか確かめてください"); return; }
  KEYS = [k]; showError(""); load(true);
};
$("#key-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) saveInput(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sel.race) closeRace(); });
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const t = b.dataset;
  if (b.id === "reload") load(true);
  else if (b.id === "key-save") saveInput();
  else if (t.view) { sel.view = t.view; render(); window.scrollTo(0, 0); }
  else if (t.day) { sel.day = t.day; renderRaces(); }
  else if (t.track !== undefined) { sel.track = t.track; renderRaces(); }
  else if (t.race) { sel.race = t.race; history.pushState({ race: t.race }, "", location.href); renderRace(); }
  else if (t.step) { sel.race = t.step; history.replaceState({ race: t.step }, "", location.href); renderRace(); }
  else if (t.back !== undefined) closeRace();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
setInterval(() => { if (!document.hidden) load(); }, 300000);
// 発走時刻を過ぎた・日付が変わったら、読み込みを待たずに並べ直す
let shown = "";
setInterval(() => {
  const now = V ? today() + V.days.map((d) => d.races.map(statusOf).join()).join() : "";
  if (now !== shown) { shown = now; render(); } else renderFresh();
}, 15000);

if (history.state) history.replaceState(null, "", location.href);
if ("serviceWorker" in navigator && !LOCAL) navigator.serviceWorker.register("sw.js").catch(() => { /* 控えが作れなくても、電波があれば動く */ });
findKeys();
load();
