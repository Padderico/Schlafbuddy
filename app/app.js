/* Schlafbuddy – Oberfläche, Speichern und Abgleich zwischen den Handys.
   Daten liegen im privaten Repo (schlaf.json). Jedes Handy hält eine Kopie im localStorage,
   trägt offline weiter ein und gleicht ab, sobald Netz da ist. Das Modell steckt in model.js. */
import {
  merge, buildDays, vorhersage, rueckblick, esbPaare, tagDesEreignisses, minOf, dateOf, addDays, daysBetween, fmt, dauer,
  MIN_TAGE, ORTE, ortKey, zuletzt, dauerJeOrt, nachtTypisch, FAKTOR_NAME,
} from "./model.js";

const VERSION = "2.0.0";
const DATA_REPO = "Padderico/Schlafbuddy-Daten", DATA_PATH = "schlaf.json", PROFIL_PATH = "profil.json";
const K = { ev: "schlafbuddy.ev", gh: "schlafbuddy.gh", offen: "schlafbuddy.offen", profil: "schlafbuddy.profil", ort: "schlafbuddy.ort", modus: "schlafbuddy.modus" };

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pad = (n) => String(n).padStart(2, "0");
const lokalT = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const laden = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
const sichern = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast("Speicher voll – bitte abgleichen"); } };

/* ---------- Zustand ---------- */

let ereignisse = laden(K.ev, []);
let offen = laden(K.offen, false);           // lokale Änderungen, die noch nicht in GitHub sind
let profil = laden(K.profil, {});
let ortWahl = ortKey(laden(K.ort, "zuhause")) || "zuhause";   // wo der nächste Mittagsschlaf stattfindet
let syncStatus = "";                         // "", ok, offen, fehler
let syncFehler = "";
let alternativ = false;                      // „doch Mittag/Nacht“ umgeschaltet

const name = () => (profil.name || "").trim();
const er = () => name() || "Er";

function setzeEreignisse(liste, lokalGeaendert) {
  ereignisse = liste; sichern(K.ev, ereignisse);
  if (lokalGeaendert) { offen = true; sichern(K.offen, true); }
}
const aktiv = () => ereignisse.filter((e) => !e.del);

// Der „Tag“ beginnt um 5 Uhr: Nachts um 2 gehört noch zum Vortag.
function heute() { const d = new Date(); if (d.getHours() < 5) d.setDate(d.getDate() - 1); return lokalT(d).slice(0, 10); }
function jetztMin(tag) { const t = lokalT(); return minOf(t) + 1440 * daysBetween(tag, dateOf(t)); }

/* ---------- Hell & dunkel: abends dunkel, damit es im Kinderzimmer nicht blendet ---------- */

function setzeModus() {
  const wahl = laden(K.modus, "auto"), d = new Date(), h = d.getHours() + d.getMinutes() / 60;
  const dunkel = wahl === "dunkel" || (wahl === "auto" && (matchMedia("(prefers-color-scheme: dark)").matches || h >= 19 || h < 6.5));
  document.documentElement.dataset.modus = dunkel ? "nacht" : "tag";
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => (m.content = dunkel ? "#111327" : "#eef0f7"));
}

/* ---------- Ereignisse anlegen / ändern ---------- */

const neueId = () => "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const TYP_TEXT = {
  auf: "Morgens aufgewacht", esb: "Einschlafbegleitung", nap: "Mittagsschlaf – eingeschlafen",
  napende: "Mittagsschlaf – aufgewacht", nacht: "Eingeschlafen für die Nacht", verweigert: "Kein Mittagsschlaf",
};
const ortBei = (o) => (ORTE[ortKey(o)] ? ORTE[ortKey(o)].bei : "");
const typText = (e) => (e.typ === "esb" ? `Einschlafbegleitung (${e.fuer === "nap" ? "Mittag" : "Abend"})`
  : e.typ === "nap" && ortKey(e.ort) ? `Mittagsschlaf ${ortBei(e.ort)}` : TYP_TEXT[e.typ] || e.typ);

function eintragen(typ, extra = {}, t = lokalT()) {
  const e = { id: neueId(), typ, t, upd: Date.now(), ...extra };
  setzeEreignisse(merge(ereignisse, [e]), true);
  alternativ = false;
  render(); sync();
  toast(`${fmt(minOf(t))} ${typText(e)}`, [["Zeit ändern", () => bearbeiten(e.id)], ["Rückgängig", () => loeschen(e.id, true)]]);
  return e;
}
function aendern(id, felder) {
  const alt = ereignisse.find((e) => e.id === id); if (!alt) return;
  const neu = { ...alt, ...felder, upd: Date.now() };
  for (const k of Object.keys(neu)) if (neu[k] === undefined) delete neu[k];
  setzeEreignisse(merge(ereignisse, [neu]), true);
  render(); sync();
}
function loeschen(id, still) {
  aendern(id, { del: true });
  if (!still) toast("Gelöscht", [["Rückgängig", () => aendern(id, { del: undefined })]]); else hideToast();
}

/* ---------- GitHub ---------- */

const ghToken = () => laden(K.gh, {}).token || "";
const validToken = (t) => /^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(t || "");
const tokenUrl = (owner, n, desc) => `https://github.com/settings/personal-access-tokens/new?name=${encodeURIComponent(n)}&description=${encodeURIComponent(desc)}&target_name=${encodeURIComponent(owner)}&expires_in=none&contents=write`;
const b64e = (s) => { const b = new TextEncoder().encode(s); let x = ""; for (let i = 0; i < b.length; i += 0x8000) x += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(x); };
const b64d = (s) => new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0)));

async function gh(method, path, body) {
  const t = ghToken();
  if (!t) throw Object.assign(new Error("Kein Schlüssel auf diesem Gerät"), { code: "notoken" });
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${DATA_REPO}${path}`, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { throw Object.assign(new Error("Gerade kein Netz"), { code: "offline" }); }
  if (method === "GET" && res.status === 404) return null;
  if (res.status === 401) throw Object.assign(new Error("Schlüssel ungültig oder abgelaufen"), { code: "auth" });
  if (res.status === 403 || res.status === 404) throw Object.assign(new Error("Schlüssel darf die Schlafdaten nicht lesen/schreiben"), { code: "auth" });
  if (!res.ok) throw Object.assign(new Error("GitHub antwortet " + res.status), { code: res.status });
  return res.status === 204 ? null : res.json();
}

// Eine Zeile je Ereignis: gut lesbare Änderungen im Repo.
const datei = (liste) => `{"version":1,"ereignisse":[\n${liste.map((e) => JSON.stringify(e)).join(",\n")}\n]}\n`;

let syncLaeuft = null, syncNochmal = false;
function sync() {
  if (!ghToken()) { zeigeSync(); return Promise.resolve(); }
  if (syncLaeuft) { syncNochmal = true; return syncLaeuft; }
  syncLaeuft = (async () => {
    try {
      let geaendert = false;
      for (let versuch = 0; versuch < 4; versuch++) {
        const r = await gh("GET", `/contents/${DATA_PATH}`);
        const fern = r ? JSON.parse(b64d(r.content)).ereignisse || [] : [];
        const zusammen = merge(ereignisse, fern);
        if (JSON.stringify(zusammen) !== JSON.stringify(ereignisse)) { geaendert = true; ereignisse = zusammen; sichern(K.ev, ereignisse); }
        if (r && JSON.stringify(merge(fern, [])) === JSON.stringify(zusammen)) break;
        try {
          await gh("PUT", `/contents/${DATA_PATH}`, { message: `Schlafbuddy: ${zusammen.length} Einträge`, content: b64e(datei(zusammen)), ...(r ? { sha: r.sha } : {}) });
          break;
        } catch (e) { if (e.code === 409 || e.code === 422) continue; throw e; }   // anderes Handy war schneller → neu holen
      }
      offen = false; sichern(K.offen, false); syncStatus = "ok"; syncFehler = "";
      if (!profil.geholt || Date.now() - profil.geholt > 864e5) {
        const p = await gh("GET", `/contents/${PROFIL_PATH}`).catch(() => null);
        if (p) { profil = { ...JSON.parse(b64d(p.content)), geholt: Date.now() }; sichern(K.profil, profil); geaendert = true; }
      }
      if (geaendert) render();
    } catch (e) {
      syncStatus = e.code === "offline" ? "offen" : "fehler"; syncFehler = e.message;
    } finally {
      syncLaeuft = null; zeigeSync();
      if (syncNochmal) { syncNochmal = false; sync(); }
    }
  })();
  return syncLaeuft;
}

function zeigeSync() {
  const b = $("#sync");
  const [cls, txt] = !ghToken() ? ["offen", "nur auf diesem Handy"] : syncStatus === "fehler" ? ["fehler", "Abgleich klappt nicht"] : offen ? ["offen", "noch nicht abgeglichen"] : syncStatus === "ok" ? ["ok", "abgeglichen"] : ["", "…"];
  b.className = "sync " + cls; b.textContent = txt;
}

/* ---------- UI-Helfer ---------- */

let toastTimer;
function toast(text, knoepfe = []) {
  const t = $("#toast");
  t.innerHTML = `<span>${esc(text)}</span>${knoepfe.map((k, i) => `<button type="button" data-i="${i}">${esc(k[0])}</button>`).join("")}`;
  t.querySelectorAll("button").forEach((b) => (b.onclick = () => { hideToast(); knoepfe[+b.dataset.i][1](); }));
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, knoepfe.length ? 7000 : 3500);
}
function hideToast() { $("#toast").hidden = true; }

function sheet(html) {
  const s = $("#sheet"); s.firstElementChild.innerHTML = html; s.hidden = false;
  s.onclick = (e) => { if (e.target === s) schliessen(); };
  const f = s.querySelector("h2"); if (f) { f.tabIndex = -1; f.focus({ preventScroll: true }); }
  return s.firstElementChild;
}
function schliessen() { $("#sheet").hidden = true; }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") schliessen(); });

const wochentag = (d, opt) => { const x = new Date(d + "T12:00:00"); return opt ? x.toLocaleDateString("de-DE", opt) : `${x.toLocaleDateString("de-DE", { weekday: "short" }).replace(".", "")} ${x.getDate()}.${x.getMonth() + 1}.`; };
function tagName(d, H) {
  const a = daysBetween(d, H);
  return a === 0 ? "heute" : a === 1 ? "gestern" : a === 2 ? "vorgestern" : wochentag(d, { weekday: "long" });
}
const um = (m) => `${fmt(m)} Uhr`;
const pro30 = (w) => Math.round(Math.abs(w) * 30);

/* ---------- Tagesband: 5 bis 22 Uhr ---------- */

const ACHSE = [300, 1320];
const pos = (m) => (100 * (Math.min(Math.max(m, ACHSE[0]), ACHSE[1]) - ACHSE[0])) / (ACHSE[1] - ACHSE[0]);
const seg = (a, b, cls) => (a == null || b == null || pos(b) - pos(a) <= 0 ? "" : `<i class="s ${cls}" style="left:${pos(a).toFixed(2)}%;width:${(pos(b) - pos(a)).toFixed(2)}%"></i>`);
const ortKlasse = (wo) => (!wo ? "" : ORTE[wo] && ORTE[wo].unterwegs ? "o-unterwegs" : wo === "grosseltern" ? "o-grosseltern" : "");
const achse = () => `<div class="achse" aria-hidden="true">${[6, 9, 12, 15, 18, 21].map((x) => `<span style="left:${pos(x * 60)}%">${x}</span>`).join("")}</div>`;

// Ein Tag als Band. Mit Vorhersage (v) und Jetzt (nowM) für „Heute“, ohne für den Verlauf.
function band(T, v, nowM) {
  let s = "";
  if (T.wake != null) s += seg(ACHSE[0], T.wake, "nacht");
  else if (v && v.aufwachen) s += seg(ACHSE[0], v.aufwachen.zeit, "nacht prog");
  if (v) {
    v.naps.forEach((p, i) => {
      if (!p.istStart) {
        const e = i === 0 && v.esb.nap;
        if (e && e.start != null) s += seg(e.start, p.start, "esb prog");
        s += seg(p.start, p.ende, `nap prog ${p.nickerchen ? "o-unterwegs" : ""}`);
      }
    });
  }
  for (const n of T.naps) {
    if (n.esb != null) s += seg(n.esb, n.start, "esb");
    const e = n.end ?? (nowM != null ? Math.max(nowM, n.start + 5) : n.start + 10);
    s += seg(n.start, e, `nap ${ortKlasse(n.wo)} ${n.end == null ? "lauft" : ""}`);
    if (n.end == null && v) { const p = v.naps.find((x) => x.start === n.start); if (p && p.ende > e) s += seg(e, p.ende, `nap prog ${ortKlasse(n.wo)}`); }
  }
  if (T.bed != null) { if (T.bedEsb != null) s += seg(T.bedEsb, T.bed, "esb"); s += seg(T.bed, ACHSE[1], "nacht"); }
  else if (v && v.bett) { const e = v.esb.nacht; if (e && e.start != null) s += seg(e.start, v.bett.zeit, "esb prog"); s += seg(v.bett.zeit, ACHSE[1], "nacht prog"); }
  const jetzt = nowM != null && nowM > ACHSE[0] && nowM < ACHSE[1] ? `<span class="jetzt" style="left:${pos(nowM)}%"></span>` : "";
  return `<div class="spur">${s}</div>${jetzt}`;
}

/* ---------- Heute ---------- */

function zustand(H) {
  const jetzt = lokalT(), liste = aktiv().filter((e) => e.t <= jetzt);
  const l = liste[liste.length - 1];
  if (!l) return { art: "leer" };
  const min = (t) => (Date.parse(jetzt) - Date.parse(t)) / 6e4, alter = min(l.t);
  if (l.typ === "nacht" && alter < 16 * 60) return { art: "nacht", e: l, seit: alter };
  if (l.typ === "nap" && alter < 5 * 60) return { art: "nap", e: l, seit: alter };
  if (l.typ === "esb" && alter < 3 * 60) return { art: "esb", e: l, seit: alter };
  if (["auf", "napende", "verweigert"].includes(l.typ) && tagDesEreignisses(l)[0] === H) {
    const wach = [...liste].reverse().find((e) => e.typ === "auf" || e.typ === "napende");
    return { art: "wach", e: wach || l, seit: wach ? min(wach.t) : null };
  }
  return { art: "leer" };
}

function naechsterSchlaf(T, v, nowM) {
  const offen = T.naps.length < v.anzahl || v.naps.some((p) => p.nickerchen && !p.istStart);
  const mittag = !T.refused && offen && nowM < 16 * 60;
  return alternativ ? (mittag ? "nacht" : "nap") : (mittag ? "nap" : "nacht");
}

function bald(start, von, bis, nowM) {
  if (von != null && bis != null && nowM >= von && nowM <= bis) return `<span class="bald">jetzt</span>`;
  const d = start - nowM; return d > 0 && d <= 45 ? `<span class="bald">in ${Math.round(d)} min</span>` : "";
}

const ortChips = (aktivOrt, act = "ort", id = "") => `<div class="orte" role="radiogroup" aria-label="Wo schläft er?">${Object.entries(ORTE).map(([k, o]) =>
  `<button type="button" role="radio" aria-checked="${k === aktivOrt}" class="ort ${k === aktivOrt ? "an" : ""}" data-act="${act}" data-ort="${k}"${id ? ` data-id="${id}"` : ""}>${o.name}</button>`).join("")}</div>`;

const naechstesHtml = (was, wann, warum, badge = "") => `<div class="naechstes"><div class="was">${was}${badge}</div><div class="wann">${wann}</div><div class="warum">${warum}</div></div>`;

function viewHeute() {
  const H = heute(), nowM = jetztMin(H), days = buildDays(aktiv());
  const v = vorhersage(days, H), T = days.find((d) => d.date === H) || { date: H, wake: null, naps: [], bed: null, bedEsb: null, refused: false };
  const z = zustand(H), wer = esc(er());
  let h = "";

  if (!ghToken() && !ereignisse.length) h += `<div class="flaeche" style="margin-bottom:16px"><h2>Willkommen</h2><p class="muted small">Damit beide Handys dieselben Daten sehen und die bisherigen Monate da sind, einmal unter <a href="#/einstellungen">Mehr</a> einrichten. Eintragen geht auch sofort.</p></div>`;

  // ----- Status mit den passenden Knöpfen
  const naechst = naechsterSchlaf(T, v, nowM), istMittag = naechst === "nap";
  const pN = v.naps.find((p) => !p.istStart);
  let st;
  if (z.art === "nacht") {
    const m = v.morgen || v.aufwachen;
    st = { cls: "schlaeft", titel: `${wer} schläft`, seit: `seit ${um(minOf(z.e.t))}, ${dauer(z.seit)}`,
      next: m ? naechstesHtml("Wacht auf gegen", fmt(m.zeit), v.morgen ? `Das wären ${dauer(v.morgen.nacht)} Nachtschlaf.` : `meist zwischen ${fmt(m.von)} und ${fmt(m.bis)}`) : "",
      knoepfe: `<button class="btn primary" data-act="ev" data-typ="auf">Aufgewacht</button>` };
  } else if (z.art === "nap") {
    const p = v.naps.find((x) => x.istStart && !x.istEnde), wo = ortKey(z.e.ort);
    st = { cls: "mittag", titel: "Mittagsschlaf", seit: `seit ${um(minOf(z.e.t))}, ${dauer(z.seit)}${wo ? `, ${ORTE[wo].bei}` : ""}`,
      next: p && p.ende ? naechstesHtml("Wacht etwa auf um", fmt(p.ende), p.dauerRegel ? `${wo ? `${ORTE[wo].name}: ` : ""}meist ${dauer(p.dauer)}${p.dauerRegel.quelle === "gruppe" && wo ? " (noch wenig Daten für diesen Ort)" : ""}` : "") : "",
      knoepfe: `<button class="btn primary" data-act="ev" data-typ="napende">Aufgewacht</button>`,
      orte: `<div class="orte-titel">Wo schläft er?</div>${ortChips(wo, "ort-aendern", z.e.id)}` };
  } else if (z.art === "esb") {
    const f = z.e.fuer === "nap" ? "nap" : "nacht", e = v.esb[f];
    st = { cls: "esb", titel: `Einschlafbegleitung ${f === "nap" ? "mittags" : "abends"}`, seit: `seit ${um(minOf(z.e.t))}, ${dauer(z.seit)}`,
      next: e && e.typDauer ? `<p class="seit" style="margin-top:12px">Dauert ${f === "nap" ? "mittags" : "abends"} meist ${dauer(e.typDauer)}.</p>` : "",
      orte: f === "nap" ? `<div class="orte-titel">Wo schläft er ein?</div>${ortChips(ortWahl)}` : "",
      knoepfe: `<button class="btn schlaf ${f === "nap" ? "mittag" : ""}" data-act="ev" data-typ="${f}">Eingeschlafen</button>`,
      neben: `<button class="btn leise" data-act="esb-weg" data-id="${z.e.id}">ESB abgebrochen</button>` };
  } else if (z.art === "wach") {
    let next = "";
    if (istMittag && pN) next = naechstesHtml(pN.nickerchen ? "Vielleicht ein Nickerchen gegen" : "Mittagsschlaf gegen", fmt(pN.start), pN.nickerchen ? `kam bisher an ${pN.haeufig} solchen Tagen` : `meist zwischen ${fmt(pN.von)} und ${fmt(pN.bis)}`, bald(pN.start, pN.von, pN.bis, nowM));
    else if (!istMittag && v.bett && !v.bett.ist) next = naechstesHtml("Einschlafen gegen", fmt(v.bett.zeit), `meist zwischen ${fmt(v.bett.von)} und ${fmt(v.bett.bis)}`, bald(v.bett.zeit, v.bett.von, v.bett.bis, nowM));
    st = { cls: "", titel: `${wer} ist wach`, seit: z.seit != null ? `seit ${um(minOf(z.e.t))}, ${dauer(z.seit)}` : "", next,
      orte: istMittag ? `<div class="orte-titel">Wo schläft er?</div>${ortChips(ortWahl)}` : "",
      knoepfe: `<div class="aktionen zwei" style="margin:0"><button class="btn esb" data-act="ev" data-typ="esb" data-fuer="${naechst}">ESB startet</button><button class="btn schlaf ${istMittag ? "mittag" : ""}" data-act="ev" data-typ="${naechst}">Eingeschlafen</button></div>`,
      neben: `<button class="btn leise" data-act="umschalten">${istMittag ? "Ist der Nachtschlaf" : "Ist ein Mittagsschlaf"}</button>${istMittag ? `<button class="btn leise" data-act="ev" data-typ="verweigert">Kein Mittagsschlaf heute</button>` : ""}` };
  } else if (v.aufwachen && nowM > v.aufwachen.bis + 60) {
    // Schon lange nach der üblichen Zeit und nichts da: vermutlich nur nicht eingetragen.
    const ziel = v.naps.find((p) => !p.istStart && p.start > nowM) ? v.naps.find((p) => !p.istStart && p.start > nowM) : null;
    st = { cls: "", titel: "Heute noch nichts eingetragen", seit: `Wann ist ${wer.toLowerCase() === "er" ? "er" : wer} aufgewacht? Mit der Uhrzeit wird die Vorhersage genauer.`,
      next: ziel ? naechstesHtml("Mittagsschlaf gegen", fmt(ziel.start), `meist zwischen ${fmt(ziel.von)} und ${fmt(ziel.bis)}`)
        : v.bett ? naechstesHtml("Einschlafen gegen", fmt(v.bett.zeit), `meist zwischen ${fmt(v.bett.von)} und ${fmt(v.bett.bis)}`, bald(v.bett.zeit, v.bett.von, v.bett.bis, nowM)) : "",
      knoepfe: `<button class="btn primary" data-act="nachtragen-auf" data-zeit="${fmt(v.aufwachen.zeit)}">Aufwachzeit eintragen</button>`,
      neben: `<button class="btn leise" data-act="nachtragen">Anderes nachtragen</button>` };
  } else {
    st = { cls: "", titel: "Guten Morgen", seit: "Noch nichts eingetragen",
      next: v.aufwachen ? naechstesHtml("Aufwachen gegen", fmt(v.aufwachen.zeit), `meist zwischen ${fmt(v.aufwachen.von)} und ${fmt(v.aufwachen.bis)}`) : "",
      knoepfe: `<button class="btn primary" data-act="ev" data-typ="auf">Aufgewacht</button>` };
  }
  h += `<section class="held ${st.cls}" aria-label="Jetzt"><div class="zustand">${st.titel}</div><div class="seit">${st.seit}</div>
    <div class="band" role="img" aria-label="${esc(bandText(T, v))}">${band(T, v, nowM)}${achse()}</div>
    ${st.next || ""}${st.orte || ""}
    <div class="aktionen">${st.knoepfe}</div>${st.neben ? `<div class="nebenaktionen">${st.neben}</div>` : ""}</section>`;

  // ----- Der Tag als Zeitleiste
  h += `<section class="block"><h2>Heute</h2>`;
  if (!v.bett && !v.naps.length && T.wake == null) {
    h += `<p class="muted">Ich lerne noch. Nach ${MIN_TAGE} vollständigen Tagen gibt es die erste Vorhersage (bisher ${v.tageGelernt}).</p>`;
  } else {
    const L = [];
    const zeile = (zeit, ca, art, titel, info, cls = "") => L.push(`<li class="${cls}"><div class="uhr">${ca ? `<span class="ca">ca.</span>` : ""}${fmt(zeit)}</div><div class="marke m-${art}"></div><div class="text"><div class="titel">${titel}</div>${info ? `<div class="info">${info}</div>` : ""}</div></li>`);
    if (T.wake != null) zeile(T.wake, false, "auf", "Aufgewacht", T.nacht != null ? `nach ${dauer(T.nacht)} Nachtschlaf` : "", "vorbei");
    else if (v.aufwachen) zeile(v.aufwachen.zeit, true, "auf", "Aufwachen", `meist zwischen ${fmt(v.aufwachen.von)} und ${fmt(v.aufwachen.bis)}`);
    if (T.refused) L.push(`<li class="vorbei"><div class="uhr">–</div><div class="marke"></div><div class="text"><div class="titel">Kein Mittagsschlaf</div></div></li>`);
    v.naps.forEach((p, i) => {
      const titel = p.nickerchen ? "Vielleicht ein Nickerchen" : v.naps.filter((x) => !x.nickerchen).length > 1 ? `${p.nr}. Mittagsschlaf` : "Mittagsschlaf";
      const art = p.nickerchen || (p.wo && ORTE[p.wo].unterwegs) ? "unterwegs" : "nap";
      const wo = p.wo ? ` ${ORTE[p.wo].bei}${p.vermutet ? " (vermutlich)" : ""}` : "";
      if (p.istEnde) zeile(p.start, false, art, `${titel}${wo}`, `${fmt(p.start)} bis ${fmt(p.ende)}, ${dauer(p.ende - p.start)}`, "vorbei");
      else if (p.istStart) zeile(p.start, false, art, `${titel} läuft${wo}`, `schläft etwa bis ${fmt(p.ende)}${p.dauer ? `, dauert hier meist ${dauer(p.dauer)}` : ""}`);
      else if (p.nickerchen) zeile(p.start, true, "unterwegs", titel, `Nach einem kurzen Schlaf unterwegs am Vormittag kam bisher an ${p.haeufig} solchen Tagen noch eins, etwa ${dauer(p.dauer)}.`, "vielleicht");
      else {
        const e = i === 0 && v.esb.nap;
        if (e && e.start != null && !(z.art === "esb" && z.e.fuer === "nap")) zeile(e.start, true, "esb", `ESB mittags starten${bald(e.start, null, null, nowM)}`, e.sweet && !e.sweet.ausserhalb ? esc(e.text) : `dauert mittags meist ${dauer(e.typDauer)}`);
        const vorher = i === 0 ? (T.wake ?? (v.aufwachen && v.aufwachen.zeit)) : v.naps[i - 1].ende;
        const wach = vorher != null && nowM > vorher && nowM < p.start + 60 ? `jetzt ${dauer(nowM - vorher)} wach` : "";
        zeile(p.start, true, "nap", `${titel}${bald(p.start, p.von, p.bis, nowM)}`, [`meist zwischen ${fmt(p.von)} und ${fmt(p.bis)}`, p.ende != null ? `schläft dann bis etwa ${fmt(p.ende)}` : "", wach].filter(Boolean).join(", "));
      }
    });
    if (v.bett && v.bett.ist) zeile(v.bett.zeit, false, "nacht", "Eingeschlafen", T.bedEsb != null ? `nach ${dauer(T.bed - T.bedEsb)} Einschlafbegleitung` : "", "vorbei");
    else if (v.bett) {
      const e = v.esb.nacht;
      if (e && e.start != null && !(z.art === "esb" && z.e.fuer !== "nap")) zeile(e.start, true, "esb", `ESB abends starten${bald(e.start, null, null, nowM)}`, e.sweet && !e.sweet.ausserhalb ? esc(e.text) : `dauert abends meist ${dauer(e.typDauer)}`);
      const info = [`meist zwischen ${fmt(v.bett.von)} und ${fmt(v.bett.bis)}`, v.bett.grob ? "grobe Schätzung" : v.bett.ausGeschaetztem ? "wird genauer, sobald der Mittagsschlaf eingetragen ist" : ""].filter(Boolean).join(", ");
      zeile(v.bett.zeit, true, "nacht", `Einschlafen${bald(v.bett.zeit, v.bett.von, v.bett.bis, nowM)}`, info);
    }
    h += `<ol class="plan">${L.join("")}</ol>`;
    for (const x of v.hinweise) h += `<div class="hinweis">${esc(x)}</div>`;
  }
  h += `</section>`;

  // ----- Wie und wo zuletzt geschlafen
  const zl = zuletzt(days, H, nowM);
  if (zl.nap || zl.nacht) {
    h += `<section class="block"><h2>Zuletzt geschlafen</h2><div class="zuletzt">`;
    if (zl.nacht) h += `<div class="fakt" style="--c:var(--nacht)"><span class="was">Nacht auf ${tagName(zl.nacht.date, H)}</span><span class="gross">${dauer(zl.nacht.dauer)}</span><span class="wann">${fmt(zl.nacht.bed)} bis ${fmt(zl.nacht.wake)}</span></div>`;
    if (zl.nap) {
      const n = zl.nap, o = n.wo && ORTE[n.wo];
      const wo = o ? `<span class="wo">${o.bei}${n.vermutet ? " (vermutlich)" : ""}</span>` : `<button class="wo" data-act="bearbeiten" data-id="${n.id}">Ort eintragen</button>`;
      h += `<div class="fakt" style="--c:${o && o.unterwegs ? "var(--unterwegs)" : "var(--mittag)"}"><span class="was">Mittagsschlaf ${tagName(n.date, H)}</span><span class="gross">${dauer(n.dauer)}</span><span class="wann">${fmt(n.start)} bis ${fmt(n.end)}</span>${wo}</div>`;
    }
    h += `</div></section>`;
  }

  // ----- Einträge des Tages
  const heuteEv = aktiv().filter((e) => tagDesEreignisses(e)[0] === H);
  h += `<section class="block"><h2>Eingetragen</h2>${eintragsListe(heuteEv)}
    <div class="nebenaktionen" style="justify-content:flex-start"><button class="btn leise" data-act="nachtragen">Nachtragen</button></div></section>`;
  return h;
}

function bandText(T, v) {
  const t = [];
  if (T.wake != null) t.push(`wach seit ${fmt(T.wake)}`); else if (v && v.aufwachen) t.push(`Aufwachen etwa ${fmt(v.aufwachen.zeit)}`);
  for (const n of T.naps) t.push(`Mittagsschlaf ${fmt(n.start)}${n.end != null ? ` bis ${fmt(n.end)}` : ""}${n.wo ? ` ${ORTE[n.wo].bei}` : ""}`);
  if (v) for (const p of v.naps) if (!p.istStart) t.push(`${p.nickerchen ? "vielleicht Nickerchen" : "Mittagsschlaf"} etwa ${fmt(p.start)} bis ${fmt(p.ende)}`);
  if (T.refused) t.push("kein Mittagsschlaf");
  if (T.bed != null) t.push(`Nacht ab ${fmt(T.bed)}`); else if (v && v.bett) t.push(`Einschlafen etwa ${fmt(v.bett.zeit)}`);
  return t.join(", ");
}

function eintragsListe(liste) {
  if (!liste.length) return `<p class="muted small">Noch nichts.</p>`;
  return `<ul class="liste">${liste.map((e) => {
    const p = e.typ === "nap" && ORTE[ortKey(e.ort)] && ORTE[ortKey(e.ort)].unterwegs ? "unterwegs" : e.typ;
    return `<li><span class="punkt p-${p}"></span><span class="zeit">${fmt(minOf(e.t))}</span><span class="typ">${esc(typText(e))}${e.approx ? ' <span class="muted small">(ungefähr)</span>' : ""}</span><button type="button" data-act="bearbeiten" data-id="${e.id}">Ändern</button></li>`;
  }).join("")}</ul>`;
}

/* ---------- Bearbeiten / Nachtragen ---------- */

function bearbeiten(id, vorlage) {
  const e = id ? ereignisse.find((x) => x.id === id) : { typ: "auf", t: lokalT(), ...vorlage };
  if (!e) return;
  const o = ortKey(e.ort);
  const c = sheet(`<h2>${id ? "Eintrag ändern" : "Nachtragen"}</h2>
    <label class="feld">Was<select name="typ">${Object.keys(TYP_TEXT).map((k) => `<option value="${k}" ${k === e.typ ? "selected" : ""}>${TYP_TEXT[k]}</option>`).join("")}</select></label>
    <label class="feld" data-fuer ${e.typ === "esb" ? "" : "hidden"}>Für<select name="fuer"><option value="nap" ${e.fuer === "nap" ? "selected" : ""}>Mittagsschlaf</option><option value="nacht" ${e.fuer !== "nap" ? "selected" : ""}>Nachtschlaf</option></select></label>
    <label class="feld" data-ort ${e.typ === "nap" ? "" : "hidden"}>Wo<select name="ort"><option value="">nicht eingetragen</option>${Object.entries(ORTE).map(([k, x]) => `<option value="${k}" ${k === o ? "selected" : ""}>${x.name}</option>`).join("")}</select></label>
    <div class="zeile"><label class="feld">Tag<input type="date" name="tag" value="${e.t.slice(0, 10)}" required></label><label class="feld">Uhrzeit<input type="time" name="zeit" value="${e.t.slice(11, 16)}" required></label></div>
    <div class="aktionen">${id ? `<div class="aktionen zwei" style="margin:0"><button class="btn gefahr" data-x="weg">Löschen</button><button class="btn primary" data-x="ok">Speichern</button></div>` : `<button class="btn primary" data-x="ok">Speichern</button>`}
    <button class="btn leise" data-x="abbruch">Abbrechen</button></div>`);
  const typ = c.querySelector("[name=typ]");
  typ.onchange = () => { c.querySelector("[data-fuer]").hidden = typ.value !== "esb"; c.querySelector("[data-ort]").hidden = typ.value !== "nap"; };
  c.querySelector("[data-x=abbruch]").onclick = schliessen;
  if (id) c.querySelector("[data-x=weg]").onclick = () => { schliessen(); loeschen(id); };
  c.querySelector("[data-x=ok]").onclick = () => {
    const tag = c.querySelector("[name=tag]").value, zeit = c.querySelector("[name=zeit]").value;
    if (!/^\d{4}-\d\d-\d\d$/.test(tag) || !/^\d\d:\d\d/.test(zeit)) { toast("Bitte Tag und Uhrzeit angeben"); return; }
    const t = `${tag}T${zeit.slice(0, 5)}`, fuer = typ.value === "esb" ? c.querySelector("[name=fuer]").value : undefined;
    const ort = typ.value === "nap" ? c.querySelector("[name=ort]").value || undefined : undefined;
    if (t > lokalT()) { toast("Das liegt in der Zukunft"); return; }
    schliessen();
    // Eine von Hand korrigierte Zeit ist keine Schätzung mehr.
    if (id) { aendern(id, { typ: typ.value, t, fuer, ort, approx: undefined }); toast("Gespeichert"); }
    else eintragen(typ.value, { ...(fuer ? { fuer } : {}), ...(ort ? { ort } : {}) }, t);
  };
}

/* ---------- Verlauf ---------- */

function viewVerlauf() {
  const days = buildDays(aktiv()), H = heute();
  if (!days.length) return `<section class="block"><h2>Verlauf</h2><p class="muted">Noch keine Tage. Sobald ihr eintragt, erscheint hier jeder Tag als Band von 5 bis 22 Uhr.</p></section>`;
  const liste = days.filter((d) => daysBetween(d.date, H) < 42).reverse();
  let h = `<section class="block"><h2>Die letzten sechs Wochen</h2>
    <div class="verlauf-kopf" aria-hidden="true"><span></span>${achse()}<span class="r">Nacht</span></div>`;
  for (const d of liste) {
    const wt = wochentag(d.date), [kurz, datum] = wt.split(" ");
    const lbl = [d.nacht != null && `Nacht davor ${dauer(d.nacht)}`, d.wake != null && `wach ${fmt(d.wake)}`, ...d.naps.map((n) => `Mittag ${fmt(n.start)} bis ${fmt(n.end)}${n.wo ? ` ${ORTE[n.wo].bei}` : ""}`), d.refused && "kein Mittagsschlaf", d.bed != null && `Nacht ab ${fmt(d.bed)}`].filter(Boolean).join(", ");
    const sonntag = new Date(d.date + "T12:00:00").getDay() === 0;   // absteigend sortiert: vor jedem Sonntag beginnt optisch eine neue Woche
    h += `<button class="tag ${sonntag ? "wochenstart" : ""}" data-act="tag" data-tag="${d.date}" aria-label="${esc(`${wochentag(d.date, { weekday: "long", day: "numeric", month: "long" })}: ${lbl}`)}"><span class="datum"><b>${kurz}</b>${datum}</span><span class="band" style="margin:0">${band(d, null, null)}</span><span class="nachtwert">${d.nacht != null ? dauer(d.nacht).replace(" h", "") : "–"}</span></button>`;
  }
  h += `<div class="legende"><span><i class="s nacht"></i>Nacht</span><span><i class="s nap"></i>Mittag zu Hause</span><span><i class="s nap o-grosseltern"></i>bei Oma &amp; Opa</span><span><i class="s nap o-unterwegs"></i>unterwegs</span><span><i class="s esb"></i>Einschlafbegleitung</span></div>
    <p class="small muted">Tag antippen, um Einträge zu sehen oder zu korrigieren. Rechts steht der Nachtschlaf vor diesem Tag in Stunden.</p></section>`;
  return h;
}

function tagDetails(tag) {
  const days = buildDays(aktiv()), d = days.find((x) => x.date === tag);
  const liste = aktiv().filter((e) => tagDesEreignisses(e)[0] === tag);
  const fakten = d ? [d.nacht != null && `Nacht davor ${dauer(d.nacht)}`, d.tagschlaf != null && d.naps.length && `Mittagsschlaf ${dauer(d.tagschlaf)}`].filter(Boolean).join(", ") : "";
  const c = sheet(`<h2>${wochentag(tag, { weekday: "long", day: "numeric", month: "long" })}</h2>${fakten ? `<p class="muted small">${fakten}</p>` : ""}${eintragsListe(liste)}<div class="aktionen"><button class="btn klein" data-x="neu">Nachtragen</button><button class="btn leise" data-x="zu">Schließen</button></div>`);
  c.querySelector("[data-x=zu]").onclick = schliessen;
  c.querySelector("[data-x=neu]").onclick = () => bearbeiten(null, { t: `${tag}T12:00` });
}

/* ---------- Gelernt ---------- */

let rueckCache = { key: "", r: null, laeuft: false };

function geprueft(r, nur = 5) {
  if (!r || !r.varianten) return "";
  const vs = r.varianten.slice(0, nur), gew = r.varianten.find((x) => x.gewaehlt);
  if (gew && !vs.includes(gew)) vs.push(gew);
  const max = Math.max(...vs.map((x) => x.fehler), 1);
  return `<div class="geprueft"><div class="kopf">Geprüft an ${r.n} Tagen, durchschnittlicher Fehler rückblickend:</div>${vs.map((x) =>
    `<div class="balken ${x.gewaehlt ? "gewaehlt" : ""}"><span class="name">${esc(x.name)}${x.gewaehlt ? " (gewählt)" : ""}</span><span class="b"><i style="width:${(100 * x.fehler) / max}%"></i></span><span class="w">± ${x.fehler} min</span></div>`).join("")}</div>`;
}

function faktorSatz(r, ziel) {
  if (!r || !r.faktor || r.wirkung == null) return "";
  const n = pro30(r.wirkung); if (!n) return "";
  const richtung = r.wirkung > 0 ? "später" : "früher";
  const was = { nacht: "mehr Nachtschlaf", tagschlaf: "mehr Mittagsschlaf", auf: "späteres Aufwachen", vorabend: "späteres Einschlafen am Vorabend" }[r.faktor] || FAKTOR_NAME[r.faktor];
  return ` Pro 30 min ${was} ${ziel} etwa ${n} min ${richtung}.`;
}

function viewMuster() {
  const days = buildDays(aktiv()), H = heute(), v = vorhersage(days, H), wer = esc(er());
  const komplett = days.filter((d) => d.date < H);
  if (komplett.length < MIN_TAGE) return `<section class="block"><h2>Gelernt</h2><p class="muted">Ich lerne noch. Nach ${MIN_TAGE} vollständigen Tagen zeige ich hier, wonach sich ${wer} richtet (bisher ${komplett.length}).</p></section>`;
  const nt = nachtTypisch(days, H);
  let h = `<section class="block"><h2>Gelernt</h2>
    <p class="erkenntnis">Aus ${komplett.length} Tagen seit ${wochentag(komplett[0].date, { day: "numeric", month: "long" })}: Gerade ${v.anzahl === 1 ? "ein Mittagsschlaf" : `${v.anzahl} Mittagsschläfe`} am Tag${nt ? `, nachts meist ${dauer(nt.median)} Schlaf` : ""}.</p>
    <p class="small muted">Jeden Tag prüfe ich mehrere einfache Regeln an euren bisherigen Tagen und nehme die, die rückblickend am besten getroffen hätte. Aufwachen, Mittagsschlaf, seine Dauer, die Nacht davor und das Einschlafen werden dabei als mögliche Gründe mitgeprüft. Ein Grund zählt erst, wenn er die Vorhersage klar verbessert. Die letzten Tage zählen am meisten, nach 10 Tagen zählt ein Tag nur noch halb.</p></section>`;

  // Aufwachen
  const a = v.aufwachRegel;
  if (a) h += `<section class="block"><h2>Aufwachen</h2><p class="erkenntnis">Meist gegen <span class="zahl">${fmt(a.uhrzeit)}</span>${a.faktor ? "." : `, egal wann ${wer.toLowerCase() === "er" ? "er" : wer} eingeschlafen ist.`}${faktorSatz(a, "wacht er")}</p>${geprueft(a)}</section>`;

  // Mittagsschlaf: wann?
  const p = v.naps.find((x) => x.regel && !x.nickerchen), r = p && p.regel;
  if (r) {
    const satz = r.regel === "uhr" ? `Gegen <span class="zahl">${fmt(r.uhrzeit)}</span>. Er richtet sich nach der Uhrzeit, nicht danach, wann er aufgewacht ist.`
      : r.regel === "fenster" ? `Nach etwa <span class="zahl">${dauer(r.wachfenster)}</span> Wachzeit, egal zu welcher Uhrzeit.`
      : `Nach Uhrzeit und Wachzeit zugleich: Ist er früh wach, wird er etwas früher müde (etwa ${Math.round((r.steigung || 0) * 30)} min pro halbe Stunde).`;
    h += `<section class="block"><h2>Mittagsschlaf: wann?</h2><p class="erkenntnis">${satz}${faktorSatz(r, "schläft er")}</p>${geprueft(r)}</section>`;
  }

  // Mittagsschlaf: wie lange und wo?
  const jeOrt = dauerJeOrt(days, H);
  if (jeOrt.length) {
    const max = Math.max(...jeOrt.map((x) => x.median));
    const daheim = jeOrt.find((x) => x.wo === "zuhause"), weg = jeOrt.filter((x) => x.wo !== "offen" && ORTE[x.wo] && ORTE[x.wo].unterwegs);
    const wegMed = weg.length ? weg.reduce((s, x) => s + x.median * x.n, 0) / weg.reduce((s, x) => s + x.n, 0) : null;
    const satz = daheim && wegMed ? `Zu Hause schläft er meist <span class="zahl">${dauer(daheim.median)}</span>, unterwegs nur etwa <span class="zahl">${dauer(wegMed)}</span>. Deshalb fragt die App, wo er einschläft.` : "Je mehr Orte eingetragen sind, desto genauer wird die Dauer.";
    const farbe = (wo) => (wo === "offen" ? "var(--surface-2)" : ORTE[wo].unterwegs ? "var(--unterwegs)" : "var(--mittag)");
    const muster = (wo) => (wo !== "offen" && ORTE[wo].unterwegs ? "o-unterwegs" : wo === "grosseltern" ? "o-grosseltern" : "");
    h += `<section class="block"><h2>Mittagsschlaf: wie lange und wo?</h2><p class="erkenntnis">${satz}</p>
      ${jeOrt.map((x) => `<div class="ortdauer"><span>${x.wo === "offen" ? "Ort fehlt" : ORTE[x.wo].name}</span><span class="b"><i class="s nap ${muster(x.wo)}" style="position:absolute;width:${(100 * x.median) / max}%;${x.wo === "offen" ? "background:var(--ink-2);opacity:.4" : `background-color:${farbe(x.wo)}`}"></i></span><span class="w">${dauer(x.median)}</span><span class="n">${x.n} Mittagsschläfe${x.vermutet ? `, davon ${x.vermutet} ohne Ort, aber mit Einschlafbegleitung (zählen als zu Hause)` : ""}</span></div>`).join("")}
      ${!jeOrt.some((x) => x.wo === "grosseltern") ? `<p class="small muted">Bei Oma &amp; Opa ist noch nichts eingetragen. Bis dahin nehme ich dort dieselbe Dauer wie zu Hause an.</p>` : ""}</section>`;
  }

  // Abends
  const br = v.bett && v.bett.regel;
  if (br) {
    const satz = br.regel === "uhr" ? `Gegen <span class="zahl">${fmt(br.uhrzeit)}</span>${br.faktor ? "." : ", egal wie lang der Mittagsschlaf war."}`
      : br.regel === "fenster" ? `Etwa <span class="zahl">${dauer(br.wachfenster)}</span> nach dem Mittagsschlaf.`
      : `Nach Uhrzeit und Wachzeit seit dem Mittagsschlaf zugleich.`;
    h += `<section class="block"><h2>Abends einschlafen</h2><p class="erkenntnis">${satz}${faktorSatz(br, "schläft er")}</p>${geprueft(br)}</section>`;
  }

  // Treffsicherheit (Rückblick ist rechenintensiv → im Hintergrund und nur bei neuen Daten)
  const key = `${ereignisse.length}|${ereignisse.reduce((m, e) => Math.max(m, e.upd || 0), 0)}|${H}`;
  if (rueckCache.key !== key && !rueckCache.laeuft && komplett.length > 20) {
    rueckCache.laeuft = true;
    setTimeout(() => {
      rueckCache = { key, r: rueckblick(komplett, 14, addDays(H, -28)), laeuft: false };
      if (route()[0] === "muster") render();
    }, 60);
  }
  const rb = rueckCache.key === key ? rueckCache.r : null;
  h += `<section class="block"><h2>Wie gut treffe ich?</h2>`;
  if (!rb) h += `<p class="muted small">${komplett.length > 20 ? "Rechne nach …" : "Dafür braucht es etwas mehr als drei Wochen Daten."}</p>`;
  else {
    h += `<p class="small muted">Letzte vier Wochen: jeden Tag nur mit dem Wissen bis zum Vortag vorhergesagt. Zum Vergleich steht dabei, wie weit „einfach wie zuletzt“ daneben lag.</p><div class="kennzahlen">`;
    if (rb.bett.n) h += `<div class="kz"><div class="w">± ${rb.bett.mae} min</div><div class="l">Einschlafen abends, ${rb.bett.in20} % auf 20 min genau (wie zuletzt: ± ${rb.bett.gestern} min)</div></div>`;
    if (rb.nap.n) h += `<div class="kz"><div class="w">± ${rb.nap.mae} min</div><div class="l">Beginn Mittagsschlaf, ${rb.nap.in20} % auf 20 min genau (wie zuletzt: ± ${rb.nap.gestern} min)</div></div>`;
    if (rb.napEnde.n) h += `<div class="kz"><div class="w">± ${rb.napEnde.mae} min</div><div class="l">Aufwachen aus dem Mittagsschlaf, wenn Beginn und Ort bekannt sind</div></div>`;
    h += `</div>`;
    if (rb.nap.n && rb.nap.mae > 30) h += `<p class="small">Der Beginn des Mittagsschlafs schwankt bei euch stark, vor allem an Tagen unterwegs. Deshalb zeige ich mittags ein Zeitfenster. Sobald er eingeschlafen ist und der Ort stimmt, wird es genau.</p>`;
  }
  h += `</section>`;

  // ESB
  h += `<section class="block"><h2>Einschlafbegleitung</h2><p class="small">Ich suche den Moment, in dem die ESB am schnellsten geht. Dafür brauche ich echte Startzeiten: bitte „ESB startet“ tippen, wenn ihr anfangt. Die Zeiten aus dem WhatsApp-Verlauf sind nur ungefähr und zählen dafür nicht.</p>`;
  for (const [art, titel] of [["nacht", "Abends"], ["nap", "Mittags"]]) {
    const e = v.esb[art] || { n: esbPaare(days, H, art).filter((x) => !x.approx).length, noetig: 15, lernt: true, typDauer: null };
    h += `<h3>${titel}</h3>`;
    if (e.lernt) h += `<div class="fortschritt" role="progressbar" aria-label="ESB ${titel}" aria-valuemin="0" aria-valuemax="${e.noetig}" aria-valuenow="${Math.min(e.n, e.noetig)}"><i style="width:${(100 * Math.min(e.n, e.noetig)) / e.noetig}%"></i></div><p class="small muted">${e.n} von ${e.noetig} mit echtem Start${e.typDauer != null ? `. Dauert bisher meist ${dauer(e.typDauer)}.` : ""}</p>`;
    else {
      const max = Math.max(...e.bereiche.map((b) => b.median), 1);
      h += e.bereiche.map((b) => `<div class="bereich ${e.sweet && b.von === e.sweet.von ? "best" : ""}"><span>${dauer(b.von)}–${dauer(b.bis)} wach</span><span class="b" style="width:${(100 * b.median) / max}%"></span><span>${dauer(b.median)}</span></div>`).join("");
      h += `<p class="small">${esc(e.text)}</p>`;
    }
  }
  h += `</section>`;
  return h;
}

/* ---------- Mehr ---------- */

function viewEinstellungen() {
  const t = ghToken(), modus = laden(K.modus, "auto");
  let h = `<section class="block"><h2>Speichern &amp; beide Handys</h2><div class="flaeche">`;
  if (!t) {
    h += `<p class="small" style="margin-top:0">Die Schlafdaten liegen privat in eurem GitHub-Repo <code>${DATA_REPO}</code>. Dafür braucht dieses Handy einmal einen Schlüssel:</p>
      <ol class="schritte small"><li>„GitHub öffnen“ antippen und anmelden.</li><li>Bei <b>Repository access</b> „Only select repositories“ → <b>${DATA_REPO.split("/")[1]}</b> wählen. <b>Contents</b> steht schon auf „Read and write“.</li><li>„Generate token“, Schlüssel kopieren und hier einfügen.</li></ol>
      <a class="btn klein" href="${tokenUrl(DATA_REPO.split("/")[0], "Schlafbuddy", "Schlafbuddy: Schlafdaten lesen und speichern")}" target="_blank" rel="noopener">GitHub öffnen</a>
      <label class="feld">Schlüssel<input name="token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…"></label>
      <button class="btn primary" data-act="token" style="width:100%">Speichern</button>
      <p class="small muted">Schon auf dem anderen Handy eingerichtet? Dort unter „Mehr“ auf „Weiteres Handy verbinden“ tippen und den QR-Code mit diesem Handy scannen.</p>`;
  } else {
    h += `<p class="small" style="margin-top:0">Dieses Handy speichert in <code>${DATA_REPO}</code> (privat). ${syncStatus === "fehler" ? `<b style="color:var(--warn)">${esc(syncFehler)}</b>` : offen ? "Ein paar Einträge warten noch auf Netz." : "Alles abgeglichen."}</p>
      <div class="aktionen zwei"><button class="btn klein" data-act="qr">Weiteres Handy verbinden</button><button class="btn klein" data-act="sync">Jetzt abgleichen</button></div>`;
  }
  h += `</div></section>
    <section class="block"><h2>Darstellung</h2><div class="flaeche"><p class="small" style="margin-top:0">Ab 19 Uhr wird die App dunkel, damit sie im Kinderzimmer nicht blendet.</p>
      <div class="wahl" role="radiogroup" aria-label="Darstellung">${[["auto", "Abends dunkel"], ["hell", "Immer hell"], ["dunkel", "Immer dunkel"]].map(([k, l]) => `<button type="button" role="radio" aria-checked="${k === modus}" class="ort ${k === modus ? "an" : ""}" data-act="modus" data-modus="${k}">${l}</button>`).join("")}</div></div></section>
    <section class="block"><h2>Daten</h2><div class="flaeche"><p class="small muted" style="margin-top:0">${aktiv().length} Einträge auf diesem Handy${name() ? `. Der Name „${esc(name())}“ kommt aus der privaten Ablage` : ""}.</p>
      <div class="aktionen"><button class="btn klein" data-act="export">Alle Einträge herunterladen</button>${t ? `<button class="btn leise gefahr" data-act="abmelden">Schlüssel von diesem Handy entfernen</button>` : ""}</div></div></section>
    <p class="small muted center">Schlafbuddy ${VERSION}</p>`;
  return h;
}

async function zeigeQr() {
  const url = `${location.origin}${location.pathname}#/verbinden/${ghToken()}`;
  let svg = "";
  try { const q = (await import("./vendor/qrcode.mjs")).default(0, "M"); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 5, margin: 3, scalable: true }); } catch (e) { svg = `<p class="small">QR-Code konnte nicht erzeugt werden.</p>`; }
  const c = sheet(`<h2>Weiteres Handy verbinden</h2><p class="small">Mit der Kamera des anderen Handys scannen und den Link öffnen. Danach sehen beide dieselben Einträge.</p>
    <div class="qrbox">${svg}</div><p class="small muted">Der Code enthält den Schlüssel. Zeigt ihn nur euren eigenen Handys.</p><div class="aktionen"><button class="btn leise" data-x="zu">Schließen</button></div>`);
  c.querySelector("[data-x=zu]").onclick = schliessen;
}

function exportieren() {
  const blob = new Blob([datei(ereignisse)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `schlafbuddy-${heute()}.json` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- Router & Render ---------- */

const VIEWS = { "": ["heute", viewHeute], verlauf: ["verlauf", viewVerlauf], muster: ["muster", viewMuster], einstellungen: ["einstellungen", viewEinstellungen] };

function route() {
  const teile = location.hash.replace(/^#\/?/, "").split("/");
  if (teile[0] === "verbinden") {
    if (validToken(teile[1])) { sichern(K.gh, { token: teile[1] }); setTimeout(() => toast("Handy verbunden, lade eure Daten …"), 50); sync(); }
    history.replaceState(null, "", location.pathname + "#/");   // Schlüssel nicht im Verlauf stehen lassen
    return VIEWS[""];
  }
  return VIEWS[teile[0]] || VIEWS[""];
}

let letzteAnsicht = "";
function render() {
  setzeModus();
  const [tab, view] = route();
  const main = $("#view"), y = window.scrollY;
  try { main.innerHTML = view(); } catch (e) { console.error(e); main.innerHTML = `<div class="flaeche"><p>Da ist etwas schiefgegangen: ${esc(e.message)}</p></div>`; }
  document.querySelectorAll(".tabs a").forEach((a) => { a.classList.toggle("aktiv", a.dataset.tab === tab); a.toggleAttribute("aria-current", a.dataset.tab === tab); });
  if (tab !== letzteAnsicht) { window.scrollTo(0, 0); letzteAnsicht = tab; } else window.scrollTo(0, y);
  $("#titel").textContent = "Schlafbuddy";
  zeigeSync();
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act;
  if (a === "ev") {
    const extra = b.dataset.fuer ? { fuer: b.dataset.fuer } : {};
    if (b.dataset.typ === "nap") extra.ort = ortWahl;
    eintragen(b.dataset.typ, extra);
  }
  else if (a === "ort") { ortWahl = b.dataset.ort; sichern(K.ort, ortWahl); render(); }
  else if (a === "ort-aendern") { aendern(b.dataset.id, { ort: b.dataset.ort }); ortWahl = b.dataset.ort; sichern(K.ort, ortWahl); toast(`Mittagsschlaf ${ORTE[b.dataset.ort].bei}`); }
  else if (a === "modus") { sichern(K.modus, b.dataset.modus); render(); }
  else if (a === "esb-weg") loeschen(b.dataset.id);
  else if (a === "umschalten") { alternativ = !alternativ; render(); }
  else if (a === "nachtragen") bearbeiten(null);
  else if (a === "nachtragen-auf") bearbeiten(null, { typ: "auf", t: `${heute()}T${b.dataset.zeit}` });
  else if (a === "bearbeiten") bearbeiten(b.dataset.id);
  else if (a === "tag") tagDetails(b.dataset.tag);
  else if (a === "qr") zeigeQr();
  else if (a === "sync") sync().then(() => toast(syncStatus === "ok" ? "Abgeglichen" : syncFehler || "Nicht abgeglichen"));
  else if (a === "export") exportieren();
  else if (a === "token") {
    const t = ($("[name=token]").value || "").trim();
    if (!validToken(t)) { toast("Das sieht nicht nach einem GitHub-Schlüssel aus (beginnt mit github_pat_)"); return; }
    sichern(K.gh, { token: t }); render();
    sync().then(() => toast(syncStatus === "ok" ? "Eingerichtet, eure Daten sind da" : syncFehler));
  } else if (a === "abmelden") {
    if (confirm("Schlüssel von diesem Handy entfernen? Die Einträge bleiben in GitHub.")) { localStorage.removeItem(K.gh); syncStatus = ""; render(); }
  }
});
$("#sync").onclick = () => { if (!ghToken()) location.hash = "#/einstellungen"; else sync(); };

window.addEventListener("hashchange", render);
window.addEventListener("online", () => sync());
document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); sync(); } });
// Zähler aktuell halten und regelmäßig das andere Handy abholen – aber nicht beim Tippen stören.
setInterval(() => { if (!document.hidden && $("#sheet").hidden && !document.activeElement?.matches("input, select")) render(); }, 30000);
setInterval(() => { if (!document.hidden) sync(); }, 90000);

render();
sync();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
