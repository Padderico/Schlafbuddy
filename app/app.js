/* Schlafbuddy – Oberfläche, Speichern und Abgleich zwischen den Handys.
   Daten liegen im privaten Repo (schlaf.json). Jedes Handy hält eine Kopie im localStorage,
   trägt offline weiter ein und gleicht ab, sobald Netz da ist. Das Modell steckt in model.js. */
import { merge, buildDays, vorhersage, rueckblick, esbPaare, tagDesEreignisses, minOf, dateOf, daysBetween, fmt, dauer, REGEL_TEXT, MIN_TAGE } from "./model.js";

const VERSION = "1.0.0";
const DATA_REPO = "Padderico/Schlafbuddy-Daten", DATA_PATH = "schlaf.json", PROFIL_PATH = "profil.json";
const K = { ev: "schlafbuddy.ev", gh: "schlafbuddy.gh", offen: "schlafbuddy.offen", profil: "schlafbuddy.profil" };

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

/* ---------- Ereignisse anlegen / ändern ---------- */

const neueId = () => "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const TYP_TEXT = {
  auf: "Morgens aufgewacht", esb: "Einschlafbegleitung", nap: "Mittagsschlaf – eingeschlafen",
  napende: "Mittagsschlaf – aufgewacht", nacht: "Eingeschlafen für die Nacht", verweigert: "Kein Mittagsschlaf",
};
const typText = (e) => (e.typ === "esb" ? `Einschlafbegleitung (${e.fuer === "nap" ? "Mittag" : "Abend"})` : TYP_TEXT[e.typ] || e.typ);

function eintragen(typ, extra = {}, t = lokalT()) {
  const e = { id: neueId(), typ, t, upd: Date.now(), ...extra };
  setzeEreignisse(merge(ereignisse, [e]), true);
  alternativ = false;
  render(); sync();
  toast(`${fmt(minOf(t))} · ${typText(e)}`, [["Zeit ändern", () => bearbeiten(e.id)], ["Rückgängig", () => loeschen(e.id, true)]]);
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
  return s.firstElementChild;
}
function schliessen() { $("#sheet").hidden = true; }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") schliessen(); });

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
  const mittag = !T.refused && T.naps.length < v.anzahl && nowM < 16 * 60;
  return alternativ ? (mittag ? "nacht" : "nap") : (mittag ? "nap" : "nacht");
}

function bald(start, von, bis, nowM) {
  if (von != null && bis != null && nowM >= von && nowM <= bis) return `<span class="bald">jetzt</span>`;
  const d = start - nowM; return d > 0 && d <= 45 ? `<span class="bald">in ${Math.round(d)} min</span>` : "";
}

function viewHeute() {
  const H = heute(), nowM = jetztMin(H), days = buildDays(aktiv());
  const v = vorhersage(days, H), T = days.find((d) => d.date === H) || { date: H, wake: null, naps: [], bed: null, refused: false };
  const z = zustand(H), wer = esc(er());
  let h = "";

  if (!ghToken() && !ereignisse.length) h += `<div class="card"><h2>Willkommen</h2><p class="muted small">Damit beide Handys dieselben Daten sehen und die bisherigen Monate da sind, einmal unter <a href="#/einstellungen">Mehr</a> einrichten. Eintragen geht auch sofort.</p></div>`;

  // Status mit den passenden Knöpfen
  const naechst = naechsterSchlaf(T, v, nowM), istMittag = naechst === "nap";
  let st;
  if (z.art === "nacht") st = { cls: "schlaeft", titel: `${wer} schläft`, seit: `seit ${fmt(minOf(z.e.t))} · ${dauer(z.seit)}`, knoepfe: `<button class="btn primary" data-act="ev" data-typ="auf">Aufgewacht</button>` };
  else if (z.art === "nap") {
    const p = v.naps.find((x) => x.istStart && !x.istEnde);
    st = { cls: "schlaeft", titel: "Mittagsschlaf", seit: `seit ${fmt(minOf(z.e.t))} · ${dauer(z.seit)}${p && p.ende ? ` · wacht etwa ${fmt(p.ende)} auf` : ""}`, knoepfe: `<button class="btn primary" data-act="ev" data-typ="napende">Aufgewacht</button>` };
  } else if (z.art === "esb") {
    const f = z.e.fuer === "nap" ? "nap" : "nacht";
    st = { cls: "esb", titel: `Einschlafbegleitung ${f === "nap" ? "mittags" : "abends"}`, seit: `seit ${fmt(minOf(z.e.t))} · ${dauer(z.seit)}`,
      knoepfe: `<button class="btn schlaf" data-act="ev" data-typ="${f}">Eingeschlafen</button>`,
      neben: `<button class="btn leise klein" data-act="esb-weg" data-id="${z.e.id}">ESB abgebrochen</button>` };
  } else if (z.art === "wach") {
    st = { cls: "", titel: `${wer} ist wach`, seit: z.seit != null ? `seit ${fmt(minOf(z.e.t))} · ${dauer(z.seit)}` : "",
      knoepfe: `<div class="aktionen zwei" style="margin:0"><button class="btn esb" data-act="ev" data-typ="esb" data-fuer="${naechst}">ESB startet</button><button class="btn schlaf" data-act="ev" data-typ="${naechst}">Eingeschlafen</button></div>`,
      neben: `<span class="small muted" style="align-self:center">Gilt für: <b>${istMittag ? "Mittagsschlaf" : "Nachtschlaf"}</b></span><button class="btn leise klein" data-act="umschalten">${istMittag ? "Ist der Nachtschlaf" : "Ist ein Mittagsschlaf"}</button>${istMittag ? `<button class="btn leise klein" data-act="ev" data-typ="verweigert">Kein Mittagsschlaf heute</button>` : ""}` };
  } else st = { cls: "", titel: "Guten Morgen", seit: "Noch nichts eingetragen", knoepfe: `<button class="btn primary" data-act="ev" data-typ="auf">Aufgewacht</button>` };

  h += `<section class="card status ${st.cls}"><div class="zustand">${st.titel}</div><div class="seit">${st.seit}</div>
    <div class="aktionen">${st.knoepfe}</div>${st.neben ? `<div class="nebenaktionen">${st.neben}</div>` : ""}</section>`;

  // Vorhersage
  h += `<section class="card"><div class="eyebrow">Heute geplant</div>`;
  if (!v.bett && !v.naps.length) {
    h += `<p class="muted">Ich lerne noch. Nach ${MIN_TAGE} vollständigen Tagen gibt es die erste Vorhersage (bisher ${v.tageGelernt}).</p>`;
  } else {
    const zeilen = [];
    if (T.wake != null) zeilen.push(`<div class="prog vorbei"><div class="was">Aufgewacht</div><div class="wann">${fmt(T.wake)}</div></div>`);
    else if (v.aufwachen) zeilen.push(`<div class="prog"><div class="was">Aufwachen</div><div class="wann">~${fmt(v.aufwachen.zeit)}</div><div class="warum">meist zwischen ${fmt(v.aufwachen.von)} und ${fmt(v.aufwachen.bis)}</div></div>`);
    if (T.refused) zeilen.push(`<div class="prog vorbei"><div class="was">Kein Mittagsschlaf</div><div class="wann">–</div></div>`);
    v.naps.forEach((p, i) => {
      const titel = v.naps.length > 1 ? `${i + 1}. Mittagsschlaf` : "Mittagsschlaf";
      if (p.istEnde) zeilen.push(`<div class="prog vorbei"><div class="was">${titel}</div><div class="wann">${fmt(p.start)}–${fmt(p.ende)}</div><div class="warum">${dauer(p.ende - p.start)}</div></div>`);
      else if (p.istStart) zeilen.push(`<div class="prog"><div class="was">${titel} läuft</div><div class="wann">bis ~${fmt(p.ende)}</div><div class="warum">seit ${fmt(p.start)}${p.dauer ? ` · dauert meist ${dauer(p.dauer)}` : ""}</div></div>`);
      else {
        const e = i === 0 && v.esb.nap;
        if (e && e.start != null && !(z.art === "esb" && z.e.fuer === "nap")) zeilen.push(`<div class="prog esb"><div class="was">ESB mittags starten${bald(e.start, null, null, nowM)}</div><div class="wann">~${fmt(e.start)}</div><div class="warum">${esc(e.sweet && !e.sweet.ausserhalb ? e.text : `dauert mittags meist ${dauer(e.typDauer)}`)}</div></div>`);
        const vorher = i === 0 ? (T.wake ?? (v.aufwachen && v.aufwachen.zeit)) : v.naps[i - 1].ende;
        const wach = vorher != null && nowM > vorher ? `wach seit ${dauer(nowM - vorher)}` : "";
        zeilen.push(`<div class="prog"><div class="was">${titel}${bald(p.start, p.von, p.bis, nowM)}</div><div class="wann">~${fmt(p.start)}</div><div class="warum">${[`meist zwischen ${fmt(p.von)} und ${fmt(p.bis)}`, wach, p.ende != null ? `schläft dann bis ~${fmt(p.ende)}` : ""].filter(Boolean).join(" · ")}</div></div>`);
      }
    });
    if (v.bett && v.bett.ist) zeilen.push(`<div class="prog vorbei"><div class="was">Eingeschlafen</div><div class="wann">${fmt(v.bett.zeit)}</div></div>`);
    else if (v.bett) {
      const e = v.esb.nacht;
      const warum = [`meist zwischen ${fmt(v.bett.von)} und ${fmt(v.bett.bis)}`, v.bett.grob ? "grobe Schätzung" : v.bett.ausGeschaetztem ? "wird genauer, sobald der Mittagsschlaf eingetragen ist" : ""].filter(Boolean).join(" · ");
      if (e && e.start != null && !(z.art === "esb" && z.e.fuer !== "nap")) zeilen.push(`<div class="prog esb"><div class="was">ESB abends starten${bald(e.start, null, null, nowM)}</div><div class="wann">~${fmt(e.start)}</div><div class="warum">${esc(e.sweet && !e.sweet.ausserhalb ? e.text : `dauert abends meist ${dauer(e.typDauer)}`)}</div></div>`);
      zeilen.push(`<div class="prog"><div class="was">Einschlafen abends${bald(v.bett.zeit, v.bett.von, v.bett.bis, nowM)}</div><div class="wann">~${fmt(v.bett.zeit)}</div><div class="warum">${warum}</div></div>`);
    }
    h += zeilen.join("");
    for (const x of v.hinweise) h += `<div class="hinweis">${esc(x)}</div>`;
  }
  h += `</section>`;

  // Einträge des Tages
  const heuteEv = aktiv().filter((e) => tagDesEreignisses(e)[0] === H);
  h += `<section class="card"><div class="eyebrow">Eingetragen</div>${eintragsListe(heuteEv)}
    <div class="nebenaktionen"><button class="btn leise klein" data-act="nachtragen">+ Nachtragen</button></div></section>`;
  return h;
}

function eintragsListe(liste) {
  if (!liste.length) return `<p class="muted small">Noch nichts.</p>`;
  return `<ul class="liste">${liste.map((e) => `<li><span class="punkt p-${e.typ}"></span><span class="zeit">${fmt(minOf(e.t))}</span><span class="typ">${esc(typText(e))}${e.approx ? ' <span class="muted small">(ungefähr)</span>' : ""}</span><button type="button" data-act="bearbeiten" data-id="${e.id}">Ändern</button></li>`).join("")}</ul>`;
}

/* ---------- Bearbeiten / Nachtragen ---------- */

function bearbeiten(id, vorlage) {
  const e = id ? ereignisse.find((x) => x.id === id) : { typ: "auf", t: lokalT(), ...vorlage };
  if (!e) return;
  const c = sheet(`<h2>${id ? "Eintrag ändern" : "Nachtragen"}</h2>
    <label class="feld">Was<select name="typ">${Object.keys(TYP_TEXT).map((k) => `<option value="${k}" ${k === e.typ ? "selected" : ""}>${TYP_TEXT[k]}</option>`).join("")}</select></label>
    <label class="feld" data-fuer ${e.typ === "esb" ? "" : "hidden"}>Für<select name="fuer"><option value="nap" ${e.fuer === "nap" ? "selected" : ""}>Mittagsschlaf</option><option value="nacht" ${e.fuer !== "nap" ? "selected" : ""}>Nachtschlaf</option></select></label>
    <div class="zeile"><label class="feld">Tag<input type="date" name="tag" value="${e.t.slice(0, 10)}" required></label><label class="feld">Uhrzeit<input type="time" name="zeit" value="${e.t.slice(11, 16)}" required></label></div>
    <div class="aktionen">${id ? `<div class="aktionen zwei" style="margin:0"><button class="btn gefahr" data-x="weg">Löschen</button><button class="btn primary" data-x="ok">Speichern</button></div>` : `<button class="btn primary" data-x="ok">Speichern</button>`}
    <button class="btn leise" data-x="abbruch">Abbrechen</button></div>`);
  const typ = c.querySelector("[name=typ]");
  typ.onchange = () => (c.querySelector("[data-fuer]").hidden = typ.value !== "esb");
  c.querySelector("[data-x=abbruch]").onclick = schliessen;
  if (id) c.querySelector("[data-x=weg]").onclick = () => { schliessen(); loeschen(id); };
  c.querySelector("[data-x=ok]").onclick = () => {
    const tag = c.querySelector("[name=tag]").value, zeit = c.querySelector("[name=zeit]").value;
    if (!/^\d{4}-\d\d-\d\d$/.test(tag) || !/^\d\d:\d\d/.test(zeit)) { toast("Bitte Tag und Uhrzeit angeben"); return; }
    const t = `${tag}T${zeit.slice(0, 5)}`, fuer = typ.value === "esb" ? c.querySelector("[name=fuer]").value : undefined;
    if (t > lokalT()) { toast("Das liegt in der Zukunft"); return; }
    schliessen();
    // Eine von Hand korrigierte Zeit ist keine Schätzung mehr.
    if (id) { aendern(id, { typ: typ.value, t, fuer, approx: undefined }); toast("Gespeichert"); }
    else eintragen(typ.value, fuer ? { fuer } : {}, t);
  };
}

/* ---------- Verlauf ---------- */

const ACHSE = [300, 1380]; // 05:00 bis 23:00
const pos = (m) => (100 * (Math.min(Math.max(m, ACHSE[0]), ACHSE[1]) - ACHSE[0])) / (ACHSE[1] - ACHSE[0]);
const seg = (tag, a, b, cls = "") => (a == null || b == null || b <= a ? "" : `<${tag}${cls ? ` class="${cls}"` : ""} style="left:${pos(a)}%;width:${pos(b) - pos(a)}%"></${tag}>`);
const wochentag = (d, opt) => { const x = new Date(d + "T12:00:00"); return opt ? x.toLocaleDateString("de-DE", opt) : `${x.toLocaleDateString("de-DE", { weekday: "short" }).replace(".", "")} ${x.getDate()}.${x.getMonth() + 1}.`; };

function viewVerlauf() {
  const days = buildDays(aktiv()), H = heute();
  if (!days.length) return `<div class="card"><p class="muted">Noch keine Tage.</p></div>`;
  const liste = days.filter((d) => daysBetween(d.date, H) < 42).reverse();
  let h = `<section class="card"><div class="eyebrow">Die letzten Wochen</div>
    <div class="zeitachse" aria-hidden="true">${[6, 9, 12, 15, 18, 21].map((x) => `<span style="left:${pos(x * 60)}%">${x}</span>`).join("")}</div>`;
  for (const d of liste) {
    const wt = wochentag(d.date);
    let s = seg("i", ACHSE[0], d.wake) + seg("i", d.bed, ACHSE[1]);
    for (const n of d.naps) s += seg("b", n.esb, n.start) + seg("i", n.start, n.end ?? n.start + 10, "nap");
    s += seg("b", d.bedEsb, d.bed);
    if (d.refused) s += `<s style="left:${pos(780)}%"></s>`;
    const lbl = [d.wake != null && `wach ${fmt(d.wake)}`, ...d.naps.map((n) => `Mittag ${fmt(n.start)} bis ${fmt(n.end)}`), d.refused && "kein Mittagsschlaf", d.bed != null && `Nacht ab ${fmt(d.bed)}`].filter(Boolean).join(", ");
    h += `<button class="tag" data-act="tag" data-tag="${d.date}" aria-label="${esc(`${wt}: ${lbl}`)}"><span class="datum">${wt}</span><span class="spur">${s}</span></button>`;
  }
  h += `<div class="legende"><span style="--c:var(--sleep)">Nacht</span><span style="--c:var(--nap)">Mittagsschlaf</span><span style="--c:var(--esb)">Einschlafbegleitung</span><span style="--c:var(--warn)">kein Mittagsschlaf</span></div>
    <p class="small muted">Tag antippen, um Einträge zu sehen oder zu korrigieren.</p></section>`;
  return h;
}

function tagDetails(tag) {
  const liste = aktiv().filter((e) => tagDesEreignisses(e)[0] === tag);
  const c = sheet(`<h2>${wochentag(tag, { weekday: "long", day: "numeric", month: "long" })}</h2>${eintragsListe(liste)}<div class="aktionen"><button class="btn klein" data-x="neu">+ Nachtragen</button><button class="btn leise" data-x="zu">Schließen</button></div>`);
  c.querySelector("[data-x=zu]").onclick = schliessen;
  c.querySelector("[data-x=neu]").onclick = () => bearbeiten(null, { t: `${tag}T12:00` });
}

/* ---------- Gelernt ---------- */

let rueckCache = { key: "", r: null };
function viewMuster() {
  const days = buildDays(aktiv()), H = heute(), v = vorhersage(days, H);
  const komplett = days.filter((d) => d.date < H);
  let h = `<section class="card"><div class="eyebrow">So lerne ich</div>
    <p class="small">Ich probiere jeden Tag drei einfache Regeln an euren bisherigen Tagen aus und nehme die, die rückblickend am besten getroffen hätte. Die letzten Tage zählen am meisten – nach 10 Tagen zählt ein Tag nur noch halb. So merke ich Entwicklungssprünge schnell.</p>
    <div class="kennzahlen"><div class="kz"><div class="w">${komplett.length}</div><div class="l">Tage erfasst${komplett.length ? ` seit ${wochentag(komplett[0].date, { day: "numeric", month: "numeric", year: "numeric" })}` : ""}</div></div>
    <div class="kz"><div class="w">${v.anzahl}</div><div class="l">${v.anzahl === 1 ? "Mittagsschlaf" : "Mittagsschläfe"} gerade üblich</div></div></div></section>`;

  const regelKarte = (titel, r, extra) => {
    if (!r) return `<section class="card"><h2>${titel}</h2><p class="muted small">Noch zu wenige Tage.</p></section>`;
    const namen = { uhr: "Feste Uhrzeit", fenster: "Feste Wachzeit", mix: "Beides gemischt" };
    return `<section class="card"><h2>${titel}</h2><p class="small">${esc(er())} ${REGEL_TEXT[r.regel]}.</p>${extra || ""}
      <ul class="regeln">${Object.entries(r.alle).map(([k, f]) => `<li class="${k === r.regel ? "gewaehlt" : ""}"><span>${namen[k]}${k === r.regel ? " ✓" : ""}</span><span class="num">± ${f} min</span></li>`).join("")}</ul>
      <p class="small muted">Durchschnittlicher Fehler rückblickend, aus ${r.n} Tagen.</p></section>`;
  };
  const p = v.naps[0];
  h += regelKarte("Mittagsschlaf – wann?", p && p.regel, p && p.regel ? `<p class="small muted">Typische Wachzeit davor: ${dauer(p.regel.wachfenster)}${p.dauer ? ` · Mittagsschlaf dauert meist ${dauer(p.dauer)}` : ""}.</p>` : "");
  const br = v.bett && v.bett.regel;
  h += regelKarte("Abends – wann?", br, br ? `<p class="small muted">Typische Wachzeit nach dem Mittagsschlaf: ${dauer(br.wachfenster)}.</p>` : "");

  // Treffsicherheit (Rückblick ist rechenintensiv → nur bei neuen Daten neu rechnen)
  const key = `${ereignisse.length}|${ereignisse.reduce((m, e) => Math.max(m, e.upd || 0), 0)}|${H}`;
  if (rueckCache.key !== key) rueckCache = { key, r: komplett.length > 20 ? rueckblick(komplett, 14) : null };
  const r = rueckCache.r;
  if (r && (r.nap.n || r.bett.n)) {
    h += `<section class="card"><h2>Wie gut treffe ich?</h2><p class="small muted">Rückblickend: jeden Tag nur mit dem Wissen bis zum Vortag vorhergesagt.</p>
      <div class="kennzahlen">${r.bett.n ? `<div class="kz"><div class="w">± ${r.bett.mae} min</div><div class="l">Abends · ${r.bett.in20} % auf 20 min genau (einfach „wie zuletzt“: ± ${r.bett.gestern} min)</div></div>` : ""}
      ${r.nap.n ? `<div class="kz"><div class="w">± ${r.nap.mae} min</div><div class="l">Mittags · ${r.nap.in20} % auf 20 min genau (einfach „wie zuletzt“: ± ${r.nap.gestern} min)</div></div>` : ""}</div>
      ${r.nap.n && r.nap.mae > 30 ? `<p class="small">Der Mittagsschlaf schwankt bei euch stark (Unterwegs, Kinderwagen, Auto). Deshalb zeige ich mittags ein Zeitfenster und die Wachzeit – abends ist die Vorhersage deutlich verlässlicher.</p>` : ""}</section>`;
  }

  // ESB
  h += `<section class="card"><h2>Einschlafbegleitung</h2><p class="small">Ich suche den Moment, in dem die ESB am schnellsten geht. Dafür brauche ich echte Startzeiten: bitte „ESB startet“ tippen, wenn ihr anfangt.</p>`;
  for (const [art, titel] of [["nacht", "Abends"], ["nap", "Mittags"]]) {
    const e = v.esb[art] || { n: esbPaare(days, H, art).filter((x) => !x.approx).length, noetig: 15, lernt: true, typDauer: null };
    h += `<h3>${titel}</h3>`;
    if (e.lernt) h += `<div class="fortschritt" role="progressbar" aria-label="ESB ${titel}" aria-valuemin="0" aria-valuemax="${e.noetig}" aria-valuenow="${Math.min(e.n, e.noetig)}"><i style="width:${(100 * Math.min(e.n, e.noetig)) / e.noetig}%"></i></div><p class="small muted">${e.n} von ${e.noetig} ESB mit erfasstem Start${e.typDauer != null ? ` · dauert bisher meist ${dauer(e.typDauer)}` : ""}</p>`;
    else {
      const max = Math.max(...e.bereiche.map((b) => b.median), 1);
      h += e.bereiche.map((b) => `<div class="bereich ${e.sweet && b.von === e.sweet.von ? "best" : ""}"><span>${dauer(b.von)}–${dauer(b.bis)} wach</span><span class="b" style="width:${(100 * b.median) / max}%"></span><span>${dauer(b.median)}</span></div>`).join("");
      h += `<p class="small">${esc(e.text)}</p>`;
    }
  }
  h += `</section>`;
  return h;
}

/* ---------- Einstellungen ---------- */

function viewEinstellungen() {
  const t = ghToken();
  let h = `<section class="card"><h2>Speichern & beide Handys</h2>`;
  if (!t) {
    h += `<p class="small">Die Schlafdaten liegen privat in eurem GitHub-Repo <code>${DATA_REPO}</code>. Dafür braucht dieses Handy einmal einen Schlüssel:</p>
      <ol class="schritte small"><li>„GitHub öffnen“ antippen und anmelden.</li><li>Bei <b>Repository access</b> „Only select repositories“ → <b>${DATA_REPO.split("/")[1]}</b> wählen. <b>Contents</b> steht schon auf „Read and write“.</li><li>„Generate token“, Schlüssel kopieren und hier einfügen.</li></ol>
      <a class="btn klein" href="${tokenUrl(DATA_REPO.split("/")[0], "Schlafbuddy", "Schlafbuddy: Schlafdaten lesen und speichern")}" target="_blank" rel="noopener">GitHub öffnen</a>
      <label class="feld">Schlüssel<input name="token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…"></label>
      <button class="btn primary" data-act="token">Speichern</button>
      <p class="small muted">Schon auf dem anderen Handy eingerichtet? Dort unter „Mehr“ → „Weiteres Handy verbinden“ den QR-Code zeigen und mit diesem Handy scannen.</p>`;
  } else {
    h += `<p class="small">Dieses Handy speichert in <code>${DATA_REPO}</code> (privat). ${syncStatus === "fehler" ? `<b style="color:var(--warn)">${esc(syncFehler)}</b>` : offen ? "Ein paar Einträge warten noch auf Netz." : "Alles abgeglichen."}</p>
      <div class="aktionen"><button class="btn" data-act="qr">Weiteres Handy verbinden</button><button class="btn klein" data-act="sync">Jetzt abgleichen</button></div>`;
  }
  h += `</section>
    <section class="card"><h2>Daten</h2><p class="small muted">${aktiv().length} Einträge auf diesem Handy${name() ? ` · der Name „${esc(name())}“ kommt aus der privaten Ablage` : ""}.</p>
      <div class="aktionen"><button class="btn klein" data-act="export">Alle Einträge herunterladen</button>${t ? `<button class="btn leise klein gefahr" data-act="abmelden">Schlüssel von diesem Handy entfernen</button>` : ""}</div></section>
    <p class="small muted center">Schlafbuddy ${VERSION}</p>`;
  return h;
}

async function zeigeQr() {
  const url = `${location.origin}${location.pathname}#/verbinden/${ghToken()}`;
  let svg = "";
  try { const q = (await import("./vendor/qrcode.mjs")).default(0, "M"); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 5, margin: 3, scalable: true }); } catch (e) { svg = `<p class="small">QR-Code konnte nicht erzeugt werden.</p>`; }
  const c = sheet(`<h2>Weiteres Handy verbinden</h2><p class="small">Mit der Kamera des anderen Handys scannen und den Link öffnen. Danach sehen beide dieselben Einträge.</p>
    <div class="qrbox">${svg}</div><p class="small muted">Der Code enthält den Schlüssel – nur dem eigenen Handy zeigen.</p><div class="aktionen"><button class="btn leise" data-x="zu">Schließen</button></div>`);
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
    if (validToken(teile[1])) { sichern(K.gh, { token: teile[1] }); setTimeout(() => toast("Handy verbunden – lade eure Daten …"), 50); sync(); }
    history.replaceState(null, "", location.pathname + "#/");   // Schlüssel nicht im Verlauf stehen lassen
    return VIEWS[""];
  }
  return VIEWS[teile[0]] || VIEWS[""];
}

let letzteAnsicht = "";
function render() {
  const [tab, view] = route();
  const main = $("#view"), y = window.scrollY;
  try { main.innerHTML = view(); } catch (e) { console.error(e); main.innerHTML = `<div class="card"><p>Da ist etwas schiefgegangen: ${esc(e.message)}</p></div>`; }
  document.querySelectorAll(".tabs a").forEach((a) => { a.classList.toggle("aktiv", a.dataset.tab === tab); a.toggleAttribute("aria-current", a.dataset.tab === tab); });
  if (tab !== letzteAnsicht) { window.scrollTo(0, 0); letzteAnsicht = tab; } else window.scrollTo(0, y);
  $("#titel").textContent = name() ? `Schlafbuddy · ${name()}` : "Schlafbuddy";
  zeigeSync();
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act;
  if (a === "ev") eintragen(b.dataset.typ, b.dataset.fuer ? { fuer: b.dataset.fuer } : {});
  else if (a === "esb-weg") loeschen(b.dataset.id);
  else if (a === "umschalten") { alternativ = !alternativ; render(); }
  else if (a === "nachtragen") bearbeiten(null);
  else if (a === "bearbeiten") bearbeiten(b.dataset.id);
  else if (a === "tag") tagDetails(b.dataset.tag);
  else if (a === "qr") zeigeQr();
  else if (a === "sync") sync().then(() => toast(syncStatus === "ok" ? "Abgeglichen" : syncFehler || "Nicht abgeglichen"));
  else if (a === "export") exportieren();
  else if (a === "token") {
    const t = ($("[name=token]").value || "").trim();
    if (!validToken(t)) { toast("Das sieht nicht nach einem GitHub-Schlüssel aus (beginnt mit github_pat_)"); return; }
    sichern(K.gh, { token: t }); render();
    sync().then(() => toast(syncStatus === "ok" ? "Eingerichtet – eure Daten sind da" : syncFehler));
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
