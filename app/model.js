/* Schlafbuddy – das lernende Modell (Version 2).
   Reine Funktionen ohne DOM, damit sie im Browser und in den Tests (Node) gleich laufen.

   Grundidee: Für jede Vorhersage gibt es mehrere einfache Regeln, die ein Kind haben kann:
     - "uhr":     Es schläft ungefähr zur selben Uhrzeit, egal wann es aufgewacht ist.
     - "fenster": Es schläft eine bestimmte Zeit nach dem letzten Aufwachen (Wachfenster).
     - "mix":     Etwas dazwischen (gewichtete Gerade, Steigung zwischen 0 und 1).
   Jede Regel kann zusätzlich einen Faktor mitnehmen: Nachtschlaf, Mittagsschlaf insgesamt, Aufwachzeit,
   Einschlafen am Vorabend. Das Modell sagt jeden bisherigen Tag mit den übrigen Tagen vorher (Leave-one-out)
   und nimmt die Variante, die rückblickend am besten getroffen hätte. Eine aufwendigere Variante gewinnt nur,
   wenn sie klar besser ist (mind. 3 min) – so lernt es echte Zusammenhänge statt Zufall.
   Jüngere Tage zählen stärker (Halbwertszeit), damit Entwicklungssprünge schnell ankommen.

   Wo er schläft (zu Hause, bei Oma & Opa, Kinderwagen, Buggy, Auto), bestimmt vor allem, wie lange:
   Unterwegs sind Mittagsschläfe meist deutlich kürzer.

   Zeiten sind Minuten seit Mitternacht des Tages. Ein Einschlafen nach Mitternacht zählt als > 1440,
   das Einschlafen am Vorabend als negative Zahl (19:45 → −255). */

export const HALBWERT_TAGE = 10;      // nach 10 Tagen zählt ein Tag nur noch halb
export const FENSTER_TAGE = 35;       // ältere Tage werden nicht mehr betrachtet
export const MIN_TAGE = 5;            // darunter gibt es keine Vorhersage
export const ESB_MIN_ABENDE = 15;     // ab so vielen Abenden mit ESB-Start wird der Sweet Spot gesucht
export const SPARSAM_MIN = 3;         // eine aufwendigere Regel muss rückblickend so viel besser treffen
export const FAKTOR_MIN_TAGE = 10;    // ein Faktor wird erst ab so vielen Tagen mit Wert geprüft

/* ---------- Ereignisse → Tage ---------- */

// Ereignis: {id, typ, t: "YYYY-MM-DDTHH:MM", fuer?: "nap"|"nacht", ort?: Ort, del?: true, upd?: number, approx?: true}
// typ: auf (morgens aufgewacht), esb (Einschlafbegleitung beginnt), nap (Mittagsschlaf beginnt),
//      napende (aus dem Mittagsschlaf aufgewacht), nacht (abends eingeschlafen), verweigert (kein Mittagsschlaf)
export const TYPEN = ["auf", "esb", "nap", "napende", "nacht", "verweigert"];

// Wo der Mittagsschlaf stattfand. "bett" stammt aus dem Import und heißt jetzt "zuhause".
export const ORTE = {
  zuhause: { name: "Zu Hause", bei: "zu Hause", unterwegs: false },
  grosseltern: { name: "Oma & Opa", bei: "bei Oma & Opa", unterwegs: false },
  kinderwagen: { name: "Kinderwagen", bei: "im Kinderwagen", unterwegs: true },
  buggy: { name: "Buggy", bei: "im Buggy", unterwegs: true },
  auto: { name: "Auto", bei: "im Auto", unterwegs: true },
};
export const ortKey = (o) => (o === "bett" ? "zuhause" : o && Object.prototype.hasOwnProperty.call(ORTE, o) ? o : null);
export const istUnterwegs = (n) => !!(n && n.wo && ORTE[n.wo].unterwegs);

export const minOf = (t) => +t.slice(11, 13) * 60 + +t.slice(14, 16);
export const dateOf = (t) => t.slice(0, 10);
export const addDays = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
export const fmt = (m) => { if (m == null || !isFinite(m)) return "–"; m = Math.round(m); const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
export const dauer = (m) => { if (m == null || !isFinite(m)) return "–"; m = Math.round(m); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h`; };

// Zusammenführen zweier Ereignislisten (zwei Handys): je id gewinnt die jüngste Änderung.
export function merge(a, b) {
  const m = new Map();
  for (const e of [...(a || []), ...(b || [])]) {
    const o = m.get(e.id);
    if (!o || (e.upd || 0) > (o.upd || 0)) m.set(e.id, e);
  }
  return [...m.values()].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

// Ein Nacht-Einschlafen (und die ESB dazu) vor 5 Uhr gehört zum Vortag.
export function tagDesEreignisses(e) {
  const d = dateOf(e.t), m = minOf(e.t);
  if ((e.typ === "nacht" || (e.typ === "esb" && e.fuer === "nacht")) && m < 300) return [addDays(d, -1), m + 1440];
  return [d, m];
}

export function buildDays(events) {
  const ev = (events || []).filter((e) => !e.del && TYPEN.includes(e.typ)).sort((x, y) => (x.t < y.t ? -1 : 1));
  const days = new Map();
  const day = (d) => { if (!days.has(d)) days.set(d, { date: d, wake: null, naps: [], bed: null, bedEsb: null, refused: false, approx: false }); return days.get(d); };
  let offenesNap = null, esb = null;
  for (const e of ev) {
    const [d, m] = tagDesEreignisses(e), D = day(d);
    if (e.typ === "auf") { if (D.wake == null || m < D.wake) D.wake = m; offenesNap = null; }
    else if (e.typ === "esb") esb = { d, m, fuer: e.fuer || null, approx: !!e.approx };
    else if (e.typ === "nap") {
      const n = { start: m, end: null, esb: null, ort: ortKey(e.ort), id: e.id };
      if (esb && esb.d === d && m - esb.m >= 0 && m - esb.m <= 180 && esb.fuer !== "nacht") { n.esb = esb.m; if (esb.approx) D.approx = true; }
      esb = null; D.naps.push(n); offenesNap = { d, n };
    }
    else if (e.typ === "napende") { if (offenesNap && offenesNap.d === d && m > offenesNap.n.start) offenesNap.n.end = m; offenesNap = null; }
    else if (e.typ === "nacht") {
      D.bed = m;
      if (esb && esb.d === d && m - esb.m >= 0 && m - esb.m <= 180 && esb.fuer !== "nap") { D.bedEsb = esb.m; if (esb.approx) D.approx = true; }
      esb = null; offenesNap = null;
    }
    else if (e.typ === "verweigert") D.refused = true;
  }
  const liste = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (let i = 0; i < liste.length; i++) {
    const D = liste[i], V = liste[i - 1];
    D.naps.sort((a, b) => a.start - b.start);
    // Ohne eingetragenen Ort: mit Einschlafbegleitung war er fast immer zu Hause im Bett.
    for (const n of D.naps) { n.wo = n.ort || (n.esb != null ? "zuhause" : null); n.vermutet = !n.ort && !!n.wo; }
    D.tagschlaf = D.naps.length && D.naps.every((n) => n.end != null) ? D.naps.reduce((s, n) => s + n.end - n.start, 0) : D.refused && !D.naps.length ? 0 : null;
    D.vorabend = V && V.bed != null && daysBetween(V.date, D.date) === 1 ? V.bed - 1440 : null;
    D.nacht = D.vorabend != null && D.wake != null ? D.wake - D.vorabend : null;
  }
  return liste;
}

/* ---------- Statistik-Bausteine ---------- */

export const gewicht = (alter) => Math.pow(0.5, alter / HALBWERT_TAGE);

export function wQuantil(werte, gew, q) {
  const p = werte.map((v, i) => [v, gew[i]]).filter(([v, w]) => v != null && isFinite(v) && w > 0).sort((a, b) => a[0] - b[0]);
  if (!p.length) return null;
  const sum = p.reduce((s, x) => s + x[1], 0);
  let acc = 0;
  for (const [v, w] of p) { acc += w; if (acc >= q * sum) return v; }
  return p[p.length - 1][0];
}
const wMedian = (v, g) => wQuantil(v, g, 0.5);
function wMittel(v, g) {
  let s = 0, sw = 0;
  v.forEach((x, i) => { if (x != null && isFinite(x)) { s += x * g[i]; sw += g[i]; } });
  return sw ? s / sw : 0;
}

function loese(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    const d = M[i][i]; if (Math.abs(d) < 1e-9) return null;
    for (let j = i; j <= n; j++) M[i][j] /= d;
    for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i]; for (let j = i; j <= n; j++) M[r][j] -= f * M[i][j]; }
  }
  return M.map((r) => r[n]);
}

// Gewichtete Gerade y ≈ c0 + Σ cj·Xj (Spalten zentriert), robust gegen Ausreißer (Huber, 20 min)
// und leicht geschrumpft. grenzen[j] = [min, max] begrenzt eine Steigung (z. B. Wachfenster-Anteil 0…1).
// Läuft im Rückblick tausendfach – deshalb ohne Hilfsarrays in den Schleifen.
function robusteGerade(X, y, g, grenzen = []) {
  const k = X.length ? X[0].length : 0, N = y.length;
  const w = Float64Array.from(g), c = new Float64Array(k + 1);
  c[0] = wMedian(y, g);
  for (let it = 0; it < 3; it++) {
    const fest = new Array(k).fill(null);
    for (let runde = 0; runde < 2; runde++) {
      const frei = []; for (let j = 0; j < k; j++) if (fest[j] == null) frei.push(j);
      const n = frei.length + 1, A = Array.from({ length: n }, () => new Float64Array(n)), r = new Float64Array(n);
      for (let i = 0; i < N; i++) {
        const xi = X[i], wi = w[i];
        let yy = y[i]; for (let j = 0; j < k; j++) if (fest[j] != null) yy -= fest[j] * xi[j];
        for (let a = 0; a < n; a++) {
          const ra = a ? xi[frei[a - 1]] : 1;
          r[a] += wi * ra * yy;
          for (let b = a; b < n; b++) A[a][b] += wi * ra * (b ? xi[frei[b - 1]] : 1);
        }
      }
      for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) A[a][b] = A[b][a];
      for (let a = 1; a < n; a++) A[a][a] *= 1.05;
      const s = loese(A.map((z) => Array.from(z)), Array.from(r)); if (!s) return Array.from(c);
      c[0] = s[0]; frei.forEach((j, i) => (c[j + 1] = s[i + 1])); for (let j = 0; j < k; j++) if (fest[j] != null) c[j + 1] = fest[j];
      let neu = false;
      for (const j of frei) { const gr = grenzen[j]; if (gr && (c[j + 1] < gr[0] || c[j + 1] > gr[1])) { fest[j] = Math.min(gr[1], Math.max(gr[0], c[j + 1])); neu = true; } }
      if (!neu) break;
    }
    for (let i = 0; i < N; i++) {
      let res = y[i] - c[0]; for (let j = 0; j < k; j++) res -= X[i][j] * c[j + 1];
      w[i] = g[i] * Math.min(1, 20 / Math.max(1e-6, Math.abs(res)));
    }
  }
  return Array.from(c);
}

/* ---------- Regeln lernen ---------- */

export const REGEL_TEXT = {
  uhr: "schläft zur gewohnten Uhrzeit, egal wann er aufgewacht ist",
  fenster: "schläft nach einer festen Wachzeit",
  mix: "richtet sich nach Uhrzeit und Wachzeit zugleich",
};
export const REGEL_NAME = { uhr: "Feste Uhrzeit", fenster: "Feste Wachzeit", mix: "Uhrzeit & Wachzeit" };
export const FAKTOR_NAME = { nacht: "Nachtschlaf", tagschlaf: "Mittagsschlaf insgesamt", auf: "Aufwachzeit", vorabend: "Einschlafen am Vorabend" };
export const varianteName = (regel, faktor) => REGEL_NAME[regel] + (faktor ? ` + ${FAKTOR_NAME[faktor] || faktor}` : "");

// Eine Variante an Beispielen festmachen. Liefert {f(x, z), steig, wirkung} oder null.
function baue(form, faktor, B, G) {
  const off = (b) => (form === "fenster" ? b.x : 0);
  if (!faktor && form !== "mix") {
    const v = wMedian(B.map((b) => b.y - off(b)), G);
    return { f: (x) => (form === "fenster" ? x : 0) + v, steig: null, wirkung: null };
  }
  const mx = form === "mix" ? wMittel(B.map((b) => b.x), G) : 0;
  const mz = faktor ? wMittel(B.map((b) => b.z && b.z[faktor]), G) : 0;
  const zv = (z) => { const v = z && z[faktor]; return v != null && isFinite(v) ? v - mz : 0; };
  const X = B.map((b) => [...(form === "mix" ? [b.x - mx] : []), ...(faktor ? [zv(b.z)] : [])]);
  if (form === "mix" && B.every((b) => Math.abs(b.x - mx) < 1e-6) && !faktor) return { f: () => wMedian(B.map((b) => b.y), G), steig: 0, wirkung: null };
  const c = robusteGerade(X, B.map((b) => b.y - off(b)), G, form === "mix" ? [[0, 1]] : []);
  const steig = form === "mix" ? c[1] : null, wirkung = faktor ? c[c.length - 1] : null;
  return { f: (x, z) => (form === "fenster" ? x : 0) + c[0] + (form === "mix" ? steig * (x - mx) : 0) + (faktor ? wirkung * zv(z) : 0), steig, wirkung };
}

// Beispiele: [{date, x (Vorgänger-Zeit), y (Ziel-Zeit), z?: {faktor: wert}}].
// optionen.formen: welche Grundregeln, optionen.faktoren: welche Faktoren geprüft werden.
export function lerneRegel(beispiele, heute, optionen = {}) {
  const formen = optionen.formen || ["uhr", "fenster", "mix"], faktoren = optionen.faktoren || [];
  const B = beispiele.filter((b) => isFinite(b.x) && isFinite(b.y) && daysBetween(b.date, heute) > 0 && daysBetween(b.date, heute) <= FENSTER_TAGE);
  if (B.length < MIN_TAGE) return null;
  const g = B.map((b) => gewicht(daysBetween(b.date, heute)));
  const varianten = formen.map((f) => [f, null]);
  for (const k of faktoren) {
    const werte = B.map((b) => b.z && b.z[k]).filter((v) => v != null && isFinite(v));
    if (werte.length < FAKTOR_MIN_TAGE) continue;
    const eins = werte.map(() => 1);
    if (wQuantil(werte, eins, 0.75) - wQuantil(werte, eins, 0.25) < 10) continue;   // ohne Streuung nichts zu lernen
    for (const f of formen) if (f !== "mix") varianten.push([f, k]);
  }
  // Leave-one-out: jeden Tag mit den übrigen vorhersagen, Fehler gewichtet mitteln.
  const bewertung = [];
  for (const [form, faktor] of varianten) {
    let s = 0, sw = 0; const res = [], resG = [];
    for (let i = 0; i < B.length; i++) {
      const T = B.filter((_, j) => j !== i), G = g.filter((_, j) => j !== i), m = baue(form, faktor, T, G);
      if (!m) continue;
      const r = B[i].y - m.f(B[i].x, B[i].z); res.push(r); resG.push(g[i]); s += g[i] * Math.abs(r); sw += g[i];
    }
    if (sw) bewertung.push({ form, faktor, fehler: s / sw, res, resG, komplex: (form === "mix" ? 1 : 0) + (faktor ? 1 : 0) });
  }
  if (!bewertung.length) return null;
  // Die einfachste Variante, die höchstens 3 min schlechter ist als die beste.
  const bestF = Math.min(...bewertung.map((b) => b.fehler));
  const wahl = [...bewertung].sort((a, b) => a.komplex - b.komplex || a.fehler - b.fehler).find((b) => b.fehler <= bestF + SPARSAM_MIN);
  const m = baue(wahl.form, wahl.faktor, B, g);
  const lo = wQuantil(wahl.res, wahl.resG, 0.25), hi = wQuantil(wahl.res, wahl.resG, 0.75);
  return {
    regel: wahl.form, faktor: wahl.faktor, text: REGEL_TEXT[wahl.form], f: (x, z) => m.f(x, z || {}), fehler: wahl.fehler,
    alle: Object.fromEntries(bewertung.filter((b) => !b.faktor).map((b) => [b.form, Math.round(b.fehler)])),
    varianten: bewertung.map((b) => ({ regel: b.form, faktor: b.faktor, name: varianteName(b.form, b.faktor), fehler: Math.round(b.fehler), gewaehlt: b === wahl })).sort((a, b) => a.fehler - b.fehler),
    spanne: [Math.min(lo, -5), Math.max(hi, 5)], n: B.length,
    steigung: m.steig, wirkung: m.wirkung,
    wachfenster: wMedian(B.map((b) => b.y - b.x), g),
    uhrzeit: wMedian(B.map((b) => b.y), g),
  };
}

/* ---------- Tagesphase erkennen ---------- */

// Wie viele Mittagsschläfe sind gerade üblich? (gewichteter Median der letzten 14 Tage)
export function napAnzahl(days, heute) {
  const D = days.filter((d) => d.date < heute && daysBetween(d.date, heute) <= 14 && (d.naps.length || d.refused));
  if (!D.length) return 1;
  return Math.max(1, Math.round(wMedian(D.map((d) => d.naps.length), D.map((d) => gewicht(daysBetween(d.date, heute))))));
}

// Ein Tag "passt zur Phase", wenn er so viele Mittagsschläfe hatte wie gerade üblich.
const phasenTage = (days, heute, anzahl) => days.filter((d) => d.date < heute && !d.refused && d.naps.length === anzahl && d.naps.every((n) => n.end != null));

// Wie lange dauert ein Mittagsschlaf hier? Erst der Ort selbst (ab 5 Beispielen), dann die Gruppe
// (zu Hause/Oma & Opa oder unterwegs), dann alle. Ohne Ort wird „zu Hause“ angenommen.
export function dauerRegel(days, heute, wo) {
  const alle = [];
  for (const d of days) if (d.date < heute) for (const n of d.naps) if (n.end != null) alle.push({ date: d.date, x: n.start, y: n.end, wo: n.wo, unterwegs: istUnterwegs(n) });
  const unterwegs = !!(wo && ORTE[wo] && ORTE[wo].unterwegs);
  const stufen = [];
  if (wo) stufen.push(["ort", alle.filter((b) => b.wo === wo)]);
  stufen.push(["gruppe", alle.filter((b) => b.unterwegs === unterwegs)], ["alle", alle]);
  for (const [quelle, B] of stufen) {
    const r = lerneRegel(B, heute);
    if (r) return { ...r, quelle, wo };
  }
  return null;
}

/* ---------- Vorhersage für einen Tag ---------- */

const ende = (r, s) => Math.max(s + 20, r.f(s));

export function vorhersage(days, heute) {
  const anzahl = napAnzahl(days, heute), P = phasenTage(days, heute, anzahl);
  const gestern = days.find((d) => d.date === addDays(heute, -1));
  const T = days.find((d) => d.date === heute) || { date: heute, wake: null, naps: [], bed: null, refused: false, vorabend: gestern && gestern.bed != null ? gestern.bed - 1440 : null, nacht: null };
  const out = { heute, anzahl, naps: [], bett: null, esb: { nap: null, nacht: null }, hinweise: [], tageGelernt: P.length, aufwachen: null, aufwachRegel: null, morgen: null, dauerJeOrt: null };

  // Aufwachen: typische Uhrzeit, ggf. verschoben durch das Einschlafen am Vorabend.
  const wBsp = days.filter((d) => d.wake != null).map((d) => ({ date: d.date, x: 0, y: d.wake, z: { vorabend: d.vorabend } }));
  const wReg = lerneRegel(wBsp, heute, { formen: ["uhr"], faktoren: ["vorabend"] });
  out.aufwachRegel = wReg;
  let vorEnde = T.wake, geschaetzt = false;
  if (vorEnde == null && wReg) {
    vorEnde = wReg.f(0, { vorabend: T.vorabend }); geschaetzt = true;
    out.aufwachen = { zeit: vorEnde, von: vorEnde + wReg.spanne[0], bis: vorEnde + wReg.spanne[1] };
  }
  const tagFaktoren = { nacht: T.nacht, auf: T.wake ?? (out.aufwachen && out.aufwachen.zeit), vorabend: T.vorabend };

  // Mittagsschläfe nacheinander: Start aus dem Ende des vorigen Schlafs, Ende aus der typischen Dauer am Ort.
  const wieviele = T.refused ? 0 : Math.max(anzahl, T.naps.length);
  for (let i = 0; i < wieviele; i++) {
    const ist = T.naps[i];
    const vor = (d) => (i === 0 ? d.wake : d.naps[i - 1].end);
    const start = i < anzahl ? lerneRegel(P.filter((d) => vor(d) != null).map((d) => ({ date: d.date, x: vor(d), y: d.naps[i].start, z: { nacht: d.nacht } })), heute, { faktoren: ["nacht"] }) : null;
    if ((!start || vorEnde == null) && !ist) break;
    const s = ist ? ist.start : start.f(vorEnde, tagFaktoren);
    const wo = ist ? ist.wo : null;
    const lang = anzahl > 1 && !istUnterwegs(ist) && i < anzahl
      ? lerneRegel(P.map((d) => ({ date: d.date, x: d.naps[i].start, y: d.naps[i].end })), heute) || dauerRegel(days, heute, wo)
      : dauerRegel(days, heute, wo);
    const e = ist && ist.end != null ? ist.end : lang ? ende(lang, s) : null;
    out.naps.push({
      nr: i + 1, start: s, ende: e, istStart: !!ist, istEnde: !!(ist && ist.end != null), wo, vermutet: !!(ist && ist.vermutet), id: ist && ist.id,
      von: start ? s + start.spanne[0] : s, bis: start ? s + start.spanne[1] : s, regel: start, dauerRegel: lang,
      dauer: lang ? Math.max(20, lang.f(s) - s) : null,
    });
    vorEnde = e;
  }

  // Nach einem kurzen Schlaf unterwegs am Vormittag kommt oft noch ein Nickerchen – das zeigen wir als Möglichkeit.
  const n1 = T.naps[0];
  if (anzahl === 1 && T.naps.length === 1 && n1.end != null && istUnterwegs(n1) && n1.end - n1.start < 90 && n1.end < 14 * 60) {
    const aehnlich = days.filter((d) => d.date < heute && daysBetween(d.date, heute) <= FENSTER_TAGE && d.naps[0] && d.naps[0].end != null && istUnterwegs(d.naps[0]) && d.naps[0].end - d.naps[0].start < 90 && d.naps[0].end < 14 * 60);
    const mit = aehnlich.filter((d) => d.naps[1] && d.naps[1].end != null);
    if (aehnlich.length >= 3 && mit.length * 2 >= aehnlich.length) {
      const g = mit.map((d) => gewicht(daysBetween(d.date, heute)));
      const s = n1.end + wMedian(mit.map((d) => d.naps[1].start - d.naps[0].end), g), l = wMedian(mit.map((d) => d.naps[1].end - d.naps[1].start), g);
      out.naps.push({ nr: 2, start: s, ende: s + l, istStart: false, istEnde: false, nickerchen: true, von: s - 30, bis: s + 30, dauer: l, haeufig: `${mit.length} von ${aehnlich.length}`, wo: null });
      vorEnde = s + l;
    }
  }

  // Abends: aus dem Ende des letzten Mittagsschlafs (oder dem Aufwachen, wenn er ausgefallen ist).
  const tagschlaf = out.naps.reduce((s, n) => s + (n.ende != null ? n.ende - n.start : 0), 0);
  if (T.refused && !T.naps.length) {
    const ohne = days.filter((d) => d.date < heute && d.refused && !d.naps.length && d.wake != null && d.bed != null);
    const r = ohne.length >= MIN_TAGE ? lerneRegel(ohne.map((d) => ({ date: d.date, x: d.wake, y: d.bed })), heute) : null;
    const normal = lerneRegel(days.filter((d) => d.date < heute && d.bed != null && !d.refused).map((d) => ({ date: d.date, x: 0, y: d.bed })), heute, { formen: ["uhr"] });
    const wake = T.wake ?? (out.aufwachen && out.aufwachen.zeit);
    if (r && wake != null) out.bett = { zeit: r.f(wake), von: r.f(wake) + r.spanne[0], bis: r.f(wake) + r.spanne[1], regel: r };
    else if (normal) {
      const z = normal.f(0) - 30;
      out.bett = { zeit: z, von: z - 20, bis: z + 10, regel: normal, grob: true };
      out.hinweise.push("Ohne Mittagsschlaf ist er meist früher müde. Dafür gibt es noch wenig Daten – grobe Schätzung: etwa eine halbe Stunde früher als sonst.");
    }
  } else {
    const letzt = (d) => (d.naps.length ? d.naps[d.naps.length - 1].end : d.wake);
    const bsp = days.filter((d) => d.date < heute && !d.refused && d.bed != null && d.naps.length && d.tagschlaf != null && letzt(d) != null)
      .map((d) => ({ date: d.date, x: letzt(d), y: d.bed, z: { tagschlaf: d.tagschlaf, auf: d.wake, nacht: d.nacht } }));
    const r = lerneRegel(bsp, heute, { faktoren: ["tagschlaf", "auf", "nacht"] });
    const basis = out.naps.length ? out.naps[out.naps.length - 1].ende : vorEnde;
    if (r && basis != null) {
      const z = r.f(basis, { ...tagFaktoren, tagschlaf });
      out.bett = { zeit: z, von: z + r.spanne[0], bis: z + r.spanne[1], regel: r, ausGeschaetztem: out.naps.some((n) => !n.istEnde) || geschaetzt };
    }
  }
  if (T.bed != null) {
    out.bett = { ...(out.bett || {}), zeit: T.bed, ist: true };
    // Und morgen früh? Aus dem heutigen Einschlafen.
    if (wReg) {
      const w = wReg.f(0, { vorabend: T.bed - 1440 });
      out.morgen = { zeit: w, von: w + wReg.spanne[0], bis: w + wReg.spanne[1], nacht: w + 1440 - T.bed };
    }
  }

  out.esb.nacht = esbEmpfehlung(days, heute, "nacht", out);
  if (out.naps[0]) out.esb.nap = esbEmpfehlung(days, heute, "nap", out);
  return out;
}

/* ---------- Rückschau: wo und wie hat er zuletzt geschlafen? ---------- */

export function zuletzt(days, heute, jetzt = Infinity) {
  let nap = null, nacht = null;
  for (const d of [...days].reverse()) {
    if (d.date > heute) continue;
    if (!nap) { const n = [...d.naps].reverse().find((x) => x.end != null && (d.date < heute || x.end <= jetzt)); if (n) nap = { date: d.date, start: n.start, end: n.end, wo: n.wo, vermutet: n.vermutet, dauer: n.end - n.start, id: n.id }; }
    if (!nacht && d.nacht != null) nacht = { date: d.date, bed: d.vorabend, wake: d.wake, dauer: d.nacht };
    if (nap && nacht) break;
  }
  return { nap, nacht };
}

// Wie lange schläft er wo? (letzte 8 Wochen)
export function dauerJeOrt(days, heute) {
  const m = new Map();
  for (const d of days) {
    if (d.date >= heute || daysBetween(d.date, heute) > FENSTER_TAGE * 2) continue;
    for (const n of d.naps) {
      if (n.end == null) continue;
      const k = n.wo || "offen";
      if (!m.has(k)) m.set(k, { wo: k, werte: [], g: [], vermutet: 0 });
      const e = m.get(k); e.werte.push(n.end - n.start); e.g.push(gewicht(daysBetween(d.date, heute))); if (n.vermutet) e.vermutet++;
    }
  }
  return [...m.values()].map((e) => ({ wo: e.wo, n: e.werte.length, median: wMedian(e.werte, e.g), vermutet: e.vermutet }))
    .sort((a, b) => b.median - a.median);
}

// Typischer Nachtschlaf der letzten zwei Wochen.
export function nachtTypisch(days, heute) {
  const D = days.filter((d) => d.nacht != null && d.date <= heute && daysBetween(d.date, heute) <= 14);
  if (D.length < 3) return null;
  return { median: wMedian(D.map((d) => d.nacht), D.map((d) => gewicht(daysBetween(d.date, heute)))), n: D.length };
}

/* ---------- Einschlafbegleitung ---------- */

// Paare (Wachzeit beim ESB-Start → ESB-Dauer). Wachzeit = Minuten seit dem letzten Aufwachen.
export function esbPaare(days, heute, art) {
  const out = [];
  for (const d of days) {
    if (d.date >= heute || daysBetween(d.date, heute) > FENSTER_TAGE * 2) continue;
    if (art === "nacht") {
      if (d.bedEsb == null || d.bed == null) continue;
      const vor = d.naps.length && d.naps[d.naps.length - 1].end != null ? d.naps[d.naps.length - 1].end : d.wake;
      if (vor == null) continue;
      out.push({ date: d.date, wach: d.bedEsb - vor, dauer: d.bed - d.bedEsb, approx: d.approx });
    } else {
      const n = d.naps[0]; if (!n || n.esb == null || d.wake == null) continue;
      out.push({ date: d.date, wach: n.esb - d.wake, dauer: n.start - n.esb, approx: d.approx });
    }
  }
  return out.filter((p) => p.dauer >= 0 && p.dauer <= 150 && p.wach > 0);
}

export const ESB_MIN_JE_BEREICH = 5;

export function esbEmpfehlung(days, heute, art, v) {
  // Alle Paare zählen für die typische Dauer. Für den Sweet Spot nur echt erfasste ESB-Starts:
  // Bei importierten Tagen ist der Start aus "Einschlafen minus Dauer" zurückgerechnet. Dann hängen
  // Wachzeit und Dauer rechnerisch zusammen (längere ESB → scheinbar kürzere Wachzeit), das wäre ein Artefakt.
  const P = esbPaare(days, heute, art), g = P.map((p) => gewicht(daysBetween(p.date, heute)));
  const E = P.filter((p) => !p.approx), gE = E.map((p) => gewicht(daysBetween(p.date, heute)));
  const typDauer = P.length ? wMedian(P.map((p) => p.dauer), g) : null;
  const ziel = art === "nacht" ? v.bett && v.bett.zeit : v.naps[0] && v.naps[0].start;
  const zielVon = art === "nacht" ? v.bett && v.bett.von : v.naps[0] && v.naps[0].von;
  const zielBis = art === "nacht" ? v.bett && v.bett.bis : v.naps[0] && v.naps[0].bis;
  const vorEnde = art === "nacht" ? (v.naps.length ? v.naps[v.naps.length - 1].ende : v.aufwachen ? v.aufwachen.zeit : null) : (v.aufwachen ? v.aufwachen.zeit : null);
  const res = { art, n: E.length, nAlle: P.length, noetig: ESB_MIN_ABENDE, typDauer, start: null, sweet: null, bereiche: [], text: "", lernt: E.length < ESB_MIN_ABENDE };
  if (ziel == null || typDauer == null) { res.text = P.length ? "" : "Noch keine Einschlafbegleitung erfasst."; return res; }
  res.start = ziel - typDauer;
  if (E.length < ESB_MIN_ABENDE) { res.text = `Den besten Moment lerne ich noch (${E.length}/${ESB_MIN_ABENDE} mit erfasstem ESB-Start). Bis dahin: ESB dauert meist ${dauer(typDauer)}.`; return res; }
  // Sweet Spot: in welchem Wachzeit-Bereich (30-min-Schritte) ging die ESB am schnellsten?
  const bins = new Map();
  E.forEach((p, i) => { const k = Math.floor(p.wach / 30) * 30; if (!bins.has(k)) bins.set(k, { w: [], d: [] }); bins.get(k).w.push(gE[i]); bins.get(k).d.push(p.dauer); });
  const typE = wMedian(E.map((p) => p.dauer), gE);
  const kand = [...bins.entries()].filter(([, b]) => b.d.length >= ESB_MIN_JE_BEREICH).map(([k, b]) => ({ von: k, bis: k + 30, median: wMedian(b.d, b.w), n: b.d.length }));
  res.bereiche = [...kand].sort((a, b) => a.von - b.von);
  kand.sort((a, b) => a.median - b.median);
  const best = kand[0];
  if (best && typE - best.median >= 5) {
    res.sweet = best;
    const kandStart = vorEnde != null ? vorEnde + best.von + 15 : null;
    // Nur übernehmen, wenn der Sweet Spot zur Schlafvorhersage passt: ESB beginnt vor dem Einschlaf-Fenster
    // und endet nicht deutlich danach. Sonst nur als Beobachtung zeigen, nie als Rat zu einer anderen Schlafenszeit.
    if (kandStart != null && kandStart + best.median >= zielVon - 15 && kandStart + best.median <= zielBis + 15 && kandStart < ziel) {
      res.start = kandStart;
      res.text = `Am schnellsten ging es nach ${dauer(best.von)}–${dauer(best.bis)} Wachzeit (meist ${dauer(best.median)} statt ${dauer(typE)}).`;
    } else {
      res.sweet.ausserhalb = true;
      res.text = `Beobachtung: Nach ${dauer(best.von)}–${dauer(best.bis)} Wachzeit ging es am schnellsten (${dauer(best.median)}). Das liegt außerhalb eurer üblichen Zeiten – deshalb nur als Hinweis, keine Empfehlung.`;
    }
  } else {
    res.text = `Kein klarer bester Moment erkennbar – die Dauer hängt kaum von der Wachzeit ab (meist ${dauer(typE)}).`;
  }
  if (res.start != null && res.start >= ziel) res.start = ziel - typDauer;
  return res;
}

/* ---------- Rückblick: wie gut hätte das Modell getroffen? ---------- */

// abDatum: nur Tage ab diesem Datum bewerten (die jüngste Zeit zählt für die Anzeige mehr als der Anfang).
export function rueckblick(days, abTag = 14, abDatum = "") {
  const f = { nap: [], bett: [], napEnde: [], napGestern: [], bettGestern: [] };
  const s = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (let i = abTag; i < s.length; i++) {
    const T = s[i], heute = T.date, bekannt = s.slice(0, i);
    if (T.refused || T.wake == null || heute < abDatum) continue;
    const vorige = bekannt.filter((d) => d.naps.length === T.naps.length && !d.refused);
    if (T.naps[0]) {
      const v = vorhersage([...bekannt, { ...T, naps: [], bed: null, bedEsb: null }], heute);
      if (v.naps[0]) f.nap.push(Math.abs(v.naps[0].start - T.naps[0].start));
      const g = [...vorige].reverse().find((d) => d.naps[0]); if (g) f.napGestern.push(Math.abs(g.naps[0].start - T.naps[0].start));
      // Aufwachzeit aus dem Mittagsschlaf, wenn Beginn und Ort bekannt sind (wie in vorhersage bei einem Mittagsschlaf)
      if (T.naps[0].end != null) {
        const r = dauerRegel(bekannt, heute, T.naps[0].wo);
        if (r) f.napEnde.push(Math.abs(ende(r, T.naps[0].start) - T.naps[0].end));
      }
    }
    if (T.bed != null && T.naps.length && T.naps.every((n) => n.end != null)) {
      const v = vorhersage([...bekannt, { ...T, bed: null, bedEsb: null }], heute);
      if (v.bett) f.bett.push(Math.abs(v.bett.zeit - T.bed));
      const g = [...vorige].reverse().find((d) => d.bed != null); if (g) f.bettGestern.push(Math.abs(g.bed - T.bed));
    }
  }
  const mae = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const in20 = (a) => (a.length ? Math.round((100 * a.filter((x) => x <= 20).length) / a.length) : null);
  return {
    nap: { n: f.nap.length, mae: mae(f.nap), in20: in20(f.nap), gestern: mae(f.napGestern), gesternIn20: in20(f.napGestern) },
    napEnde: { n: f.napEnde.length, mae: mae(f.napEnde), in20: in20(f.napEnde) },
    bett: { n: f.bett.length, mae: mae(f.bett), in20: in20(f.bett), gestern: mae(f.bettGestern), gesternIn20: in20(f.bettGestern) },
  };
}
