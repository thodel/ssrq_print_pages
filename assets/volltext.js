// The free search (s/volltext.html, docs/PLAN_suche.md step 5), after ea_print. The index is written by
// ssrq_print/site_fulltext.py, its format is described there; the sums are those of site_fulltext.Reader:
// BM25 over normalised words, cosine with embeddinggemma-300m (int8), reciprocal rank fusion (k = 60) of the first
// 1,000 units of both lists; the hits are pieces, the best place of a piece counts. Model and vectors load when the
// page opens; until they are there the literal search answers.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
// the same words as ssrq_print.suchnorm.norm
const norm = s => String(s || "").replace(/ſ/g, "s").replace(/ß/g, "ss").normalize("NFKD").toLowerCase()
  .replace(/\p{M}/gu, "").replace(/v/g, "u").replace(/j/g, "i").replace(/y/g, "i").replace(/w/g, "u")
  .replace(/ae|oe|ue/g, m => m[0]).replace(/th/g, "t").replace(/ck/g, "k").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

const TRANSFORMERS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
// q4 with a plain Gather: model_q4 uses GatherBlockQuantized, which onnxruntime-web (wasm) lacks
const DTYPE = "q4", FILE = "model_no_gather";
const TOP = 1000, RRF_K = 60, PAGE = 20, EXCERPT = 240;
const KIND = ["Regest", "Titel", "Quellentext"];
const box = $("#volltext"), BASE = box.dataset.index;
const params = new URLSearchParams(location.search);
const S = {q: params.get("q") || "", mode: params.get("modus") || "kombi", kanton: params.get("kanton") || "",
           band: params.get("band") || "", y0: +(params.get("von") || 0), y1: +(params.get("bis") || 0), shown: PAGE};
const status = (t, cls = "") => { $("#vstatus").textContent = t; $("#vstatus").className = "meta " + cls; };

// up to three retries: a dropped connection must not break the search
async function get(url, n = 3) {
  try { return await fetch(url); }
  catch (err) { if (!n) throw err; await new Promise(r => setTimeout(r, 400)); return get(url, n - 1); }
}
async function need(url) { const r = await get(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return r; }

let meta, N, STOP, SPLIT, PIECE, DL, YEAR, KINDS, SC, Q8, embed = null, vectors = false;
const V = k => `${BASE}${k}?b=${meta.build}`;           // a new index never meets files of the old one

// ---- index
async function loadIndex() {
  meta = await (await get(BASE + "meta.json", 3).then(r => { if (!r.ok) throw new Error(r.status); return r; })).json();
  N = meta.n; STOP = new Set(meta.stop); SPLIT = new Set(meta.split);
  const b = await (await need(V("units.bin"))).arrayBuffer();
  PIECE = new Uint32Array(b, 0, N); DL = new Uint16Array(b, 4 * N, N);
  YEAR = new Int16Array(b, 6 * N, N); KINDS = new Uint8Array(b, 8 * N, N);
}
// the vectors stay in the browser's cache storage: the server lets its files expire after ten minutes
async function loadVectors(progress) {
  let store = null;
  try {
    const name = "ssrq-suche-" + meta.build;
    for (const k of await caches.keys()) if (k.startsWith("ssrq-suche-") && k !== name) await caches.delete(k);
    store = await caches.open(name);
  } catch (err) { /* no cache storage: load them each time */ }
  const D = meta.dims, sc = new Float32Array(N), q8 = new Int8Array(N * D), todo = meta.vols.slice();
  const work = async () => {
    for (let v; (v = todo.shift());) {
      const [vol, , , a, n] = v, url = V(`vec-${vol}.bin`);
      let r = store && await store.match(url);
      if (!r) {
        r = await need(url);
        if (store) await store.put(url, r.clone()).catch(() => { store = null; });
      }
      const b = await r.arrayBuffer();
      sc.set(new Float32Array(b, 0, n), a);
      q8.set(new Int8Array(b, 4 * n, n * D), a * D);
      progress(b.byteLength);
    }
  };
  await Promise.all(Array.from({length: 8}, work));
  SC = sc; Q8 = q8; vectors = true;
}
async function loadModel(progress) {
  const {AutoModel, AutoTokenizer, env} = await import(TRANSFORMERS);
  env.allowLocalModels = false;
  const progress_callback = p => { if (p.status === "progress" && p.total) progress(p.file, p.loaded, p.total); };
  const [tok, model] = await Promise.all([AutoTokenizer.from_pretrained(meta.model),
    AutoModel.from_pretrained(meta.model, {dtype: DTYPE, model_file_name: FILE, progress_callback})]);
  embed = async q => {
    const out = await model(await tok([meta.prompt + q], {padding: true, truncation: true}));
    const v = out.sentence_embedding.data.slice(0, meta.dims), s = Math.hypot(...v) || 1;
    return Float32Array.from(v, x => x / s);
  };
}

const ix = {}, txt = {};
const bucket = w => {
  const b = SPLIT.has(w.slice(0, 2)) ? w.slice(0, 3) : w.slice(0, 2);
  return ix[b] || (ix[b] = Promise.all([
    get(V(`ix/${b}.json`)).then(r => r.ok ? r.json() : {}),
    get(V(`ix/${b}.bin`)).then(r => r.ok ? r.arrayBuffer() : new ArrayBuffer(0)).then(x => new Uint8Array(x))])
    .catch(err => { delete ix[b]; throw err; }));
};
const texts = vol => txt[vol] || (txt[vol] = need(V(`txt-${vol}.json`)).then(r => r.json()).catch(err => { delete txt[vol]; throw err; }));
const volOf = k => {
  let lo = 0, hi = meta.vols.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (meta.vols[m][3] <= k) lo = m; else hi = m - 1; }
  return meta.vols[lo];
};

// ---- the sums (as site_fulltext.Reader)
const tokens = q => [...new Set(norm(q).split(" ").filter(w => w.length > 1 && !STOP.has(w)))];
async function lex(q) {
  const s = new Float32Array(N), {k1, b, avgdl} = meta;
  for (const [w, [dir, blob]] of await Promise.all(tokens(q).sort().map(async w => [w, await bucket(w)]))) {
    if (!Object.hasOwn(dir, w)) continue;
    const [start, len, df] = dir[w], idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let i = start, k = -1; i < start + len;) {
      let gap = 0, shift = 0, byte;
      do { byte = blob[i++]; gap |= (byte & 127) << shift; shift += 7; } while (byte >= 128);
      k += gap + 1;
      const tf = blob[i++];
      s[k] += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * DL[k] / avgdl));
    }
  }
  return s;
}
function sem(q) {
  const s = new Float32Array(N), D = meta.dims;
  for (let k = 0, o = 0; k < N; k++, o += D) {
    let d = 0;
    for (let j = 0; j < D; j += 4) d += q[j] * Q8[o + j] + q[j + 1] * Q8[o + j + 1] + q[j + 2] * Q8[o + j + 2] + q[j + 3] * Q8[o + j + 3];
    s[k] = SC[k] * d;
  }
  return s;
}
function ranked(s, ok, positiveOnly) {
  const idx = [];
  for (let k = 0; k < N; k++) if ((!positiveOnly || s[k] > 0) && ok(k)) idx.push(k);
  return idx.sort((a, b) => s[b] - s[a] || a - b).slice(0, TOP);
}
function rrf(...lists) {
  const sc = new Map();
  for (const L of lists) L.forEach((k, r) => sc.set(k, (sc.get(k) || 0) + 1 / (RRF_K + r + 1)));
  return [...sc.keys()].sort((a, b) => sc.get(b) - sc.get(a));
}
function pieces(units) {
  const out = new Map();
  for (const k of units) { const p = PIECE[k]; if (out.has(p)) out.get(p).push(k); else out.set(p, [k]); }
  return [...out.values()];
}
function filter() {
  const on = meta.vols.filter(([v, , c]) => (!S.band || v === S.band) && (!S.kanton || c === S.kanton)), all = on.length === meta.vols.length;
  const inVol = new Uint8Array(N);
  if (!all) for (const [, , , a, n] of on) inVol.fill(1, a, a + n);
  return k => (all || inVol[k]) && (!S.y0 || YEAR[k] >= S.y0) && (!S.y1 || (YEAR[k] && YEAR[k] <= S.y1));
}
async function search(q, mode, ok, vec) {
  const useSem = mode !== "lex" && embed && vectors, useLex = mode !== "sem" || !useSem, lists = [];
  if (useLex) lists.push(ranked(await lex(q), ok, true));
  if (useSem) lists.push(ranked(sem(vec || await embed(q)), ok, false));
  return {hits: pieces(lists.length > 1 ? rrf(...lists) : lists[0]), how: useSem && useLex ? "kombiniert" : useSem ? "nach Bedeutung" : "wörtlich"};
}

// ---- page
let last = null, turn = 0;
async function run() {
  const q = S.q.trim(), mine = ++turn;
  history.replaceState(null, "", location.pathname + "?" + new URLSearchParams(Object.entries({q, modus: S.mode === "kombi" ? "" : S.mode,
    kanton: S.kanton, band: S.band, von: S.y0 || "", bis: S.y1 || ""}).filter(([, v]) => v)));
  if (!q) { last = null; $("#vhits").innerHTML = ""; $("#vcount").textContent = ""; $("#vmore").hidden = true; return; }
  $("#vcount").textContent = "Die Suche läuft …";
  await new Promise(r => setTimeout(r, 30));            // let the browser draw before the sums
  try {
    const r = await search(q, S.mode, filter());
    if (mine !== turn) return;                          // a newer search is under way
    last = {...r, words: new Set(tokens(q))};
    await show(mine);
  } catch (err) {
    console.error(err);
    if (mine === turn) $("#vcount").textContent = "Die Suche ist fehlgeschlagen (Verbindung?). Bitte noch einmal versuchen.";
  }
}
const mark = (text, words) => esc(text).replace(/&(?:amp|lt|gt|quot);|[\p{L}\p{M}]+/gu, w => w[0] !== "&" && words.has(norm(w)) ? `<mark>${w}</mark>` : w);
// the piece page looks for these words and scrolls there (app.js, «#stelle=»)
const jump = text => "#stelle=" + encodeURIComponent(text.slice(0, 200));
async function show(mine = turn) {
  const {hits, how, words} = last, part = hits.slice(0, S.shown);
  const T = Object.fromEntries(await Promise.all([...new Set(part.map(u => volOf(u[0])[0]))].map(async v => [v, await texts(v)])));
  if (mine !== turn) return;
  $("#vcount").textContent = hits.length ? `${hits.length} Stücke (${how})` : `Keine Treffer (${how}).`;
  $("#vhits").innerHTML = part.map(units => {
    const k = units[0], [vol, label, , a, , p0] = volOf(k), [no, title, year, href] = T[vol].d[PIECE[k] - p0];
    const kind = KINDS[k], at = units.find(u => KINDS[u] === 2), text = T[vol].u[k - a] || (at === undefined ? "" : T[vol].u[at - a]);
    const go = box.dataset.up + href + (kind === 2 ? jump(text) : "");
    const more = units.length > 1 ? ` · ${units.length - 1} weitere Stelle${units.length > 2 ? "n" : ""}` : "";
    return `<li class="vt"><a href="${esc(go)}"><b>${esc(title || "Nr. " + no)}</b></a>
      <span class="meta">${esc(label)}${no ? " Nr. " + esc(no) : ""}${year ? " · " + year : ""} · ${KIND[kind]}${more}</span>
      ${text ? `<p>${mark(text, words)}${text.length >= EXCERPT ? " …" : ""}</p>` : ""}</li>`;
  }).join("");
  $("#vmore").hidden = hits.length <= S.shown;
}

function bands() {
  const on = meta.vols.filter(([, , c]) => !S.kanton || c === S.kanton)
    .sort((a, b) => a[1].localeCompare(b[1], "de", {numeric: true}));
  if (S.band && !on.some(([v]) => v === S.band)) S.band = "";
  $("#vband").innerHTML = '<option value="">alle Bände</option>' + on.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  $("#vband").value = S.band;
}
function form() {
  $("#vkanton").innerHTML = '<option value="">alle Kantone</option>' + Object.entries(meta.cantons)
    .sort((a, b) => a[1].localeCompare(b[1], "de")).map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join("");
  if (!Object.hasOwn(meta.cantons, S.kanton)) S.kanton = "";
  if (!["kombi", "sem", "lex"].includes(S.mode)) S.mode = "kombi";
  $("#vkanton").value = S.kanton; bands();
  $("#vmode").value = S.mode; $("#vy0").value = S.y0 || ""; $("#vy1").value = S.y1 || "";
  const read = () => Object.assign(S, {q: $("#vq").value, mode: $("#vmode").value, kanton: $("#vkanton").value, band: $("#vband").value,
                                       y0: +$("#vy0").value || 0, y1: +$("#vy1").value || 0, shown: PAGE});
  $("#vform").addEventListener("submit", ev => { ev.preventDefault(); read(); run(); });
  ["#vmode", "#vband", "#vy0", "#vy1"].forEach(s => $(s).addEventListener("change", () => { read(); run(); }));
  $("#vkanton").addEventListener("change", () => { read(); bands(); run(); });
  $("#vmore").addEventListener("click", () => { S.shown += PAGE; show(); });
}

async function start() {
  box.dataset.up = document.body.dataset.up || "../";
  $("#vq").value = S.q;
  $("#vform").addEventListener("submit", ev => ev.preventDefault());
  try { await loadIndex(); }
  catch (err) { console.error(err); status("Der Suchindex ist zurzeit nicht erreichbar.", "warn"); return; }
  S.q = $("#vq").value;                                 // typed while the index was loading
  form();
  const [y, m, d] = meta.day.split("-");
  $("#vstand").textContent = `Index vom ${+d}. ${+m}. ${y}: ${meta.pieces.toLocaleString("de-CH")} Stücke, ${meta.n.toLocaleString("de-CH")} Textstellen.`
    + (box.dataset.key !== meta.key ? " Website und Index haben nicht denselben Stand: Einzelne Stücke können fehlen." : "");
  const sizes = {"": [0, meta.n * (meta.dims + 4)]};
  const tell = () => {
    const [l, t] = Object.values(sizes).reduce(([a, b], [x, z]) => [a + x, b + z], [0, 0]);
    status(`Die Suche nach Bedeutung lädt: ${Math.round(l / 1e6)} von ${Math.round(t / 1e6)} MB (nur beim ersten Besuch). Bis dahin wörtliche Treffer.`);
  };
  tell();
  run();
  try {
    await Promise.all([loadVectors(n => { sizes[""][0] += n; tell(); }), loadModel((f, l, t) => { sizes[f] = [l, t]; tell(); })]);
    status("Die Suche nach Bedeutung ist bereit.", "ok");
    if (S.mode !== "lex" && S.q) { S.shown = PAGE; run(); }
  } catch (err) {
    console.error(err);
    embed = null;
    status("Die Suche nach Bedeutung konnte nicht geladen werden. Es gilt die wörtliche Suche.", "warn");
  }
}
// for the check against Python (site_fulltext.Reader): the addresses of the pieces found; vec replaces the model
window.ssrqSuche = {norm, embed: q => embed(q), ready: () => !!embed && vectors, search: async (q, mode = "kombi", n = 100, vec) => {
  const {hits} = await search(q, mode, () => true, vec);
  return Promise.all(hits.slice(0, n).map(async u => { const v = volOf(u[0]); return (await texts(v[0])).d[PIECE[u[0]] - v[5]][3]; }));
}};
start();
