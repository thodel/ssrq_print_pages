// Zitat auflösen (s/zitat.html): «SSRQ AG I/1 Nr. 35», «AG I/1 S. 94, Z. 34», «RQ Bern IV 324» -> die Seite der Website.
// Ein Siglum einer anderen Ausgabe (baende.json "x", z. B. «RQ Arau I» = Merz, Argovia 25) führt auf diese Ausgabe.
// Dieselbe Rechnung wie ssrq_print/zitat.py (parse, pick, target); tests/test_zitat.py prüft beide gegeneinander.
// Daten: s/zitat/baende.json, s/zitat/<Band>.json (Druckbände), s/docs/<Band>.json (TEI-Bände, nur Nummern).
// Mit ?q=… geöffnet und eindeutig aufgelöst, geht die Seite gleich weiter (dauerhafte Links auf ein Zitat).

const SUP = {"⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9"};
export const key = s => String(s).replace(/ſ/g, "s").replace(/[–—‐-]/g, "-").toUpperCase().trim()
  .replace(/^(?:SSRQ|SDS|FDS)\b[\s,]*/, "").replace(/^RQ\./, "RQ").replace(/\b(?:BAND|BD)\b\.?/g, "").replace(/[\s,_]+/g, "").replace(/\.+$/, "");

const LOC_NR = /(?:^|[\s,])(?:Nr|Nro|No|n|N°|n°)\.?\s*(\d{1,4}(?:[a-zA-Z](?![a-zA-Z]))?)/i;
const LOC_PG = /(?:S|p|pag|Seite)\.?\s*(\d{1,4})(?!\d)|^(\d{1,4})(?!\d)/i;  // «377f.», «496ff.»
const LOC_LN = /\^\{?(\d{1,2})|\bZ(?:eile)?\.?\s*(\d{1,2})\b/i;

export function parse(text, aliases) {
  const t = String(text || "").replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, m => "^" + [...m].map(c => SUP[c]).join(""));
  const parts = t.trim().split(/[\s,;:]+/).filter(Boolean);
  let best = null;
  for (let i = 1; i <= parts.length; i++) if (key(parts.slice(0, i).join(" ")) in aliases) best = i;
  if (best === null) return null;
  let rest = parts.slice(best).join(" ");
  const out = {vols: aliases[key(parts.slice(0, best).join(" "))], match: parts.slice(0, best).join(" "),
               nr: null, seite: null, zeile: null};
  let m = LOC_NR.exec(" " + rest);
  if (m) { out.nr = m[1]; const r = " " + rest; rest = r.slice(0, m.index) + r.slice(m.index + m[0].length); }
  rest = rest.trim();
  m = LOC_LN.exec(rest);
  if (m) { out.zeile = m[1] || m[2]; rest = (rest.slice(0, m.index) + " " + rest.slice(m.index + m[0].length)).trim(); }
  m = LOC_PG.exec(rest);
  if (m) {
    out.seite = m[1] || m[2];
    const m2 = /^(?:ff?\.?\s*)?(\d{1,2})\b/.exec(rest.slice(m.index + m[0].length).trim());
    if (m2 && !out.zeile) out.zeile = m2[1];
  }
  return out;
}

const num = pg => { const m = /^[0-9]+/.exec(String(pg ?? "")); return m ? +m[0] : null; };

export function pageOf(ix, pg) {
  const n = num(pg);
  if (n === null) return null;
  const {pr, ed, main} = ix, rngs = [];
  if (main.length) rngs.push([main[0], main[1]]);
  rngs.push([ed[0], ed[1]], [0, pr.length - 1]);
  for (const [a, b] of rngs) for (let i = a; i <= b; i++) if (i >= 0 && i < pr.length && pr[i] === n) return i;
  return null;
}

function docAt(ix, i, line) {
  if (!(ix.ed[0] <= i && i <= ix.ed[1])) return null;
  const ln = num(line);
  let here = null;
  for (const d of ix.d) {
    if (d[0] < i || (d[0] === i && (ln === null || (d[1] || 0) <= ln))) here = d; else break;
  }
  return here;
}

function nrFits(ix, nr, seite) {
  const i = seite ? pageOf(ix, seite) : null;
  if (i === null) return true;
  const k = ix.no[nr][1];
  if (k < 0) return true;
  const start = ix.d[k][0], end = k + 1 < ix.d.length ? ix.d[k + 1][0] : ix.pr.length;
  return start <= i && i <= end;
}

// load(path) -> parsed JSON or null; path relative to the site root
export async function resolve(text, load) {
  const b = await load("s/zitat/baende.json");
  const p = parse(text, b.a);
  if (!p) {
    const xs = b.x || {}, x = parse(text, Object.fromEntries(Object.keys(xs).map(k => [k, [k]])));
    if (x) {
      const [siglum, ziel, url] = xs[x.vols[0]];
      return {ok: true, kind: "andere", siglum, ziel, url, nr: x.nr, seite: x.seite, zeile: x.zeile};
    }
    return {ok: false, why: "Band nicht erkannt"};
  }
  const vols = {};
  for (const v of p.vols) vols[v] = b.l[v] && b.l[v][1] === "v" ? await load(`s/zitat/${v}.json`) : null;
  let vol = p.vols[0];
  if (p.vols.length > 1) {
    for (const v of p.vols) {
      const ix = vols[v];
      if (!ix) continue;
      if (p.nr && p.nr in ix.no) { vol = v; break; }
      const n = p.seite && /^\d+$/.test(p.seite) ? +p.seite : null, ps = ix.pr.filter(x => Number.isInteger(x));
      if (n !== null && ps.length && Math.min(...ps) <= n && n <= Math.max(...ps)) { vol = v; break; }
    }
  }
  const [path, kind] = await target(vol, p, b, vols[vol], load);
  return {ok: true, vol, label: (b.l[vol] || [vol])[0], nr: p.nr, seite: p.seite, zeile: p.zeile, path, kind};
}

async function target(vol, p, b, ix, load) {
  let {seite, zeile, nr} = p;
  if ((b.l[vol] || [])[1] === "e") {
    if (nr) {
      const docs = await load(`s/docs/${vol}.json`) || {};
      for (const r of Object.values(docs)) if (String(r[2]) === nr) return [`e/${vol}/d/${r[6]}.html`, "stueck"];
    }
    return [`e/${vol}/index.html`, "band"];
  }
  if (!ix) return [`v/${vol}/index.html`, "band"];
  if (nr && nr in ix.no && nrFits(ix, nr, seite) && ix.no[nr][0]) return [`v/${vol}/d/${ix.no[nr][0]}.html`, "stueck"];
  if (seite && pageOf(ix, seite) === null && !zeile && String(seite).length >= 3) {
    for (const k of [2, 1]) {
      const s = String(seite);
      if (pageOf(ix, s.slice(0, -k)) !== null) { seite = s.slice(0, -k); zeile = s.slice(-k); break; }
    }
  }
  if (seite) {
    const i = pageOf(ix, seite);
    if (i !== null) {
      const d = docAt(ix, i, zeile);
      if (d && d[2]) return [`v/${vol}/d/${d[2]}.html`, "stueck"];
      return [`v/${vol}/p.html#${i}`, "seite"];
    }
  }
  return [`v/${vol}/index.html`, "band"];
}

// ---- page
if (typeof document !== "undefined" && document.getElementById("zform")) {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
  const cache = {};
  const load = path => cache[path] || (cache[path] = fetch("../" + path).then(r => r.ok ? r.json() : null).catch(() => null));
  const KIND = {stueck: "das Stück", seite: "die Seite", band: "den Band"};
  async function show(q, go) {
    $("#zout").innerHTML = "";
    if (!q.trim()) return;
    history.replaceState(null, "", "?q=" + encodeURIComponent(q));
    const r = await resolve(q, load);
    if (!r.ok) {
      $("#zout").innerHTML = `<p class="warn">Kein Band erkannt in «${esc(q)}». Bandbezeichnungen wie «AG I/1», «ZH NF I/2/1» oder ältere Sigla wie «RQ Bern IV».</p>`;
      return;
    }
    if (r.kind === "andere") {
      const at = [r.nr && `Nr. ${r.nr}`, r.seite && `S. ${r.seite}`, r.zeile && `Z. ${r.zeile}`].filter(Boolean).join(", ");
      $("#zout").innerHTML = `<p>«${esc(r.siglum)}» ist kein SSRQ-Band, sondern eine andere Ausgabe:</p>
        <p class="zhit"><a href="${esc(r.url)}" target="_blank">${esc(r.ziel || r.siglum)} ↗</a>${at ? " · " + esc(at) : ""}</p>
        <p class="meta">Seiten und Nummern dieser Ausgabe entsprechen nicht denen der SSRQ-Bände.</p>`;
      return;
    }
    const href = "../" + r.path, what = [r.nr && `Nr. ${r.nr}`, r.seite && `S. ${r.seite}`, r.zeile && `Z. ${r.zeile}`].filter(Boolean).join(", ");
    const docs = await load(`s/docs/${r.vol}.json`) || {};
    const file = r.path.split("/").pop().replace(/\.html.*$/, "");
    const row = r.kind === "stueck" ? Object.values(docs).find(x => x[6] === file) : null;
    if (go && r.kind !== "band") { location.replace(href); return; }
    $("#zout").innerHTML = `<p><b>${esc(r.label)}</b>${what ? " · " + esc(what) : ""} führt auf ${KIND[r.kind]}:</p>
      <p class="zhit"><a href="${esc(href)}">${row ? `${esc(row[2] ? "Nr. " + row[2] : "")} ${esc(row[3] || "")}${row[1] ? " (" + esc(row[1]) + ")" : ""}` : esc(r.label + (r.kind === "seite" ? ", S. " + r.seite : ""))}</a></p>
      ${r.kind === "band" ? '<p class="meta">Nummer oder Seite nicht gefunden; der Link führt auf den Band.</p>' : ""}`;
  }
  const q0 = new URLSearchParams(location.search).get("q") || "";
  $("#zq").value = q0;
  $("#zform").addEventListener("submit", ev => { ev.preventDefault(); show($("#zq").value, true); });
  show(q0, q0 !== "" && !new URLSearchParams(location.search).has("zeigen"));
}
