/* Schlafbuddy – das lernende Modell.
   Reine Funktionen ohne DOM, damit sie im Browser und in den Tests (Node) gleich laufen.

   Grundidee: Für jede Vorhersage gibt es mehrere einfache Regeln, die ein Kind haben kann:
     - "uhr":     Es schläft ungefähr zur selben Uhrzeit, egal wann es aufgewacht ist.
     - "fenster": Es schläft eine bestimmte Zeit nach dem letzten Aufwachen (Wachfenster).
     - "mix":     Etwas dazwischen (gewichtete Gerade, Steigung zwischen 0 und 1).
   Das Modell prüft jeden Tag rückblickend, welche Regel bei den letzten Tagen am besten getroffen hätte,
   und nimmt diese. Jüngere Tage zählen stärker (Halbwertszeit), damit Entwicklungssprünge schnell ankommen.

   Zeiten sind Minuten seit Mitternacht des Tages. Ein Einschlafen nach Mitternacht zählt als > 1440. */

export const HALBWERT_TAGE = 10;      // nach 10 Tagen zählt ein Tag nur noch halb
export const FENSTER_TAGE = 35;       // ältere Tage werden nicht mehr betrachtet
export const MIN_TAGE = 5;            // darunter gibt es keine Vorhersage
export const ESB_MIN_ABENDE = 15;     // ab so vielen Abenden mit ESB-Start wird der Sweet Spot gesucht

/* ---------- Ereignisse → Tage ---------- */

// Ereignis: {id, typ, t: "YYYY-MM-DDTHH:MM", fuer?: "nap"|"nacht", del?: true, upd?: number, approx?: true}
// typ: auf (morgens aufgewacht), esb (Einschlafbegleitung beginnt), nap (Mittagsschlaf beginnt),
//      napende (aus dem Mittagsschlaf aufgewacht), nacht (abends eingeschlafen), verweigert (kein Mittagsschlaf)
export const TYPEN = ["auf", "esb", "nap", "napende", "nacht", "verweigert"];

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
      const n = { start: m, end: null, esb: null };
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
  for (const D of days.values()) D.naps.sort((a, b) => a.start - b.start);
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/* ---------- Statistik-Bausteine ---------- */

export const gewicht = (alter) => Math.pow(0.5, alter / HALBWERT_TAGE);

export function wQuantil(werte, gew, q) {
  const p = werte.map((v, i) => [v, gew[i]]).filter(([v, w]) => isFinite(v) && w > 0).sort((a, b) => a[0] - b[0]);
  if (!p.length) return null;
  const sum = p.reduce((s, x) => s + x[1], 0);
  let acc = 0;
  for (const [v, w] of p) { acc += w; if (acc >= q * sum) return v; }
  return p[p.length - 1][0];
}
const wMedian = (v, g) => wQuantil(v, g, 0.5);

// Gewichtete Gerade y = a + b·x mit b auf [0,1] begrenzt.
function wGerade(xs, ys, g) {
  const sw = g.reduce((s, w) => s + w, 0); if (!sw) return null;
  const mx = xs.reduce((s, x, i) => s + x * g[i], 0) / sw, my = ys.reduce((s, y, i) => s + y * g[i], 0) / sw;
  let sxx = 0, sxy = 0; for (let i = 0; i < xs.length; i++) { sxx += g[i] * (xs[i] - mx) ** 2; sxy += g[i] * (xs[i] - mx) * (ys[i] - my); }
  const b = sxx > 1e-9 ? Math.min(1, Math.max(0, sxy / sxx)) : 0;
  return { a: my - b * mx, b };
}

/* ---------- Regeln lernen ---------- */

export const REGEL_TEXT = {
  uhr: "schläft zur gewohnten Uhrzeit, egal wann er aufgewacht ist",
  fenster: "schläft nach einer festen Wachzeit",
  mix: "richtet sich nach Uhrzeit und Wachzeit zugleich",
};

// Beispiele: [{date, x (Vorgänger-Zeit), y (Ziel-Zeit)}]. Liefert die beste Regel samt Unsicherheit.
export function lerneRegel(beispiele, heute) {
  const B = beispiele.filter((b) => isFinite(b.x) && isFinite(b.y) && daysBetween(b.date, heute) > 0 && daysBetween(b.date, heute) <= FENSTER_TAGE);
  if (B.length < MIN_TAGE) return null;
  const g = B.map((b) => gewicht(daysBetween(b.date, heute)));
  const regeln = {
    uhr: (T, G) => { const v = wMedian(T.map((b) => b.y), G); return () => v; },
    fenster: (T, G) => { const v = wMedian(T.map((b) => b.y - b.x), G); return (x) => x + v; },
    mix: (T, G) => { const l = wGerade(T.map((b) => b.x), T.map((b) => b.y), G); return l ? (x) => l.a + l.b * x : null; },
  };
  // Leave-one-out: jeden Tag mit den übrigen vorhersagen, Fehler gewichtet mitteln.
  const bewertung = {};
  for (const [name, bau] of Object.entries(regeln)) {
    let s = 0, sw = 0; const res = [], resG = [];
    for (let i = 0; i < B.length; i++) {
      const T = B.filter((_, j) => j !== i), G = g.filter((_, j) => j !== i), f = bau(T, G);
      if (!f) continue;
      const r = B[i].y - f(B[i].x); res.push(r); resG.push(g[i]); s += g[i] * Math.abs(r); sw += g[i];
    }
    if (sw) bewertung[name] = { fehler: s / sw, res, resG };
  }
  // Einfachere Regel bevorzugen, wenn "mix" nicht klar besser ist (mind. 3 min).
  let best = Object.keys(bewertung).sort((a, b) => bewertung[a].fehler - bewertung[b].fehler)[0];
  if (best === "mix") { const alt = ["uhr", "fenster"].sort((a, b) => bewertung[a].fehler - bewertung[b].fehler)[0]; if (bewertung[alt].fehler - bewertung.mix.fehler < 3) best = alt; }
  const f = regeln[best](B, g), { res, resG } = bewertung[best];
  const lo = wQuantil(res, resG, 0.25), hi = wQuantil(res, resG, 0.75);
  const mixL = wGerade(B.map((b) => b.x), B.map((b) => b.y), g);
  return {
    regel: best, text: REGEL_TEXT[best], f, fehler: bewertung[best].fehler,
    alle: Object.fromEntries(Object.entries(bewertung).map(([k, v]) => [k, Math.round(v.fehler)])),
    spanne: [Math.min(lo, -5), Math.max(hi, 5)], n: B.length,
    steigung: mixL ? mixL.b : null,
    wachfenster: wMedian(B.map((b) => b.y - b.x), g),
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

/* ---------- Vorhersage für einen Tag ---------- */

export function vorhersage(days, heute) {
  const anzahl = napAnzahl(days, heute), P = phasenTage(days, heute, anzahl);
  const T = days.find((d) => d.date === heute) || { date: heute, wake: null, naps: [], bed: null, refused: false };
  const out = { heute, anzahl, naps: [], bett: null, esb: { nap: null, nacht: null }, hinweise: [], tageGelernt: P.length, aufwachen: null };

  // Aufwachen: wenn noch nicht eingetragen, typische Uhrzeit schätzen.
  let vorEnde = T.wake, geschaetzt = false;
  const wReg = lerneRegel(P.filter((d) => d.wake != null).map((d) => ({ date: d.date, x: 0, y: d.wake })), heute);
  if (vorEnde == null && wReg) { vorEnde = wReg.f(0); geschaetzt = true; out.aufwachen = { zeit: vorEnde, von: vorEnde + wReg.spanne[0], bis: vorEnde + wReg.spanne[1] }; }

  // Mittagsschläfe nacheinander: Start aus dem Ende des vorigen Schlafs, Ende aus der typischen Dauer.
  for (let i = 0; i < anzahl && !T.refused; i++) {
    const vor = (d) => (i === 0 ? d.wake : d.naps[i - 1].end);
    const start = lerneRegel(P.filter((d) => vor(d) != null).map((d) => ({ date: d.date, x: vor(d), y: d.naps[i].start })), heute);
    const lang = lerneRegel(P.map((d) => ({ date: d.date, x: d.naps[i].start, y: d.naps[i].end })), heute);
    const ist = T.naps[i];
    if ((!start || vorEnde == null) && !ist) break;
    const s = ist ? ist.start : start.f(vorEnde);
    const e = ist && ist.end != null ? ist.end : lang ? (lang.regel === "uhr" ? Math.max(s + 20, lang.f(s)) : s + lang.wachfenster) : null;
    out.naps.push({
      nr: i + 1, start: s, ende: e, istStart: !!ist, istEnde: !!(ist && ist.end != null),
      von: start ? s + start.spanne[0] : s, bis: start ? s + start.spanne[1] : s, regel: start, dauer: lang ? lang.wachfenster : null,
    });
    vorEnde = e;
  }

  // Abends: aus dem Ende des letzten Mittagsschlafs (oder dem Aufwachen, wenn er ausgefallen ist).
  if (T.refused) {
    const ohne = days.filter((d) => d.date < heute && d.refused && d.wake != null && d.bed != null);
    const r = ohne.length >= MIN_TAGE ? lerneRegel(ohne.map((d) => ({ date: d.date, x: d.wake, y: d.bed })), heute) : null;
    const normal = lerneRegel(P.filter((d) => d.bed != null).map((d) => ({ date: d.date, x: 0, y: d.bed })), heute);
    if (r && T.wake != null) out.bett = { zeit: r.f(T.wake), von: r.f(T.wake) + r.spanne[0], bis: r.f(T.wake) + r.spanne[1], regel: r };
    else if (normal) {
      const z = normal.f(0) - 30;
      out.bett = { zeit: z, von: z - 20, bis: z + 10, regel: normal, grob: true };
      out.hinweise.push("Ohne Mittagsschlaf ist er meist früher müde. Dafür gibt es noch wenig Daten – grobe Schätzung: etwa eine halbe Stunde früher als sonst.");
    }
  } else {
    const letzt = (d) => (d.naps.length ? d.naps[d.naps.length - 1].end : d.wake);
    const r = lerneRegel(P.filter((d) => d.bed != null && letzt(d) != null).map((d) => ({ date: d.date, x: letzt(d), y: d.bed })), heute);
    const basis = out.naps.length ? out.naps[out.naps.length - 1].ende : vorEnde;
    if (r && basis != null) out.bett = { zeit: r.f(basis), von: r.f(basis) + r.spanne[0], bis: r.f(basis) + r.spanne[1], regel: r, ausGeschaetztem: out.naps.some((n) => !n.istEnde) || geschaetzt };
  }
  if (T.bed != null) out.bett = { ...(out.bett || {}), zeit: T.bed, ist: true };

  out.esb.nacht = esbEmpfehlung(days, heute, "nacht", out);
  if (out.naps[0]) out.esb.nap = esbEmpfehlung(days, heute, "nap", out);
  return out;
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

export function rueckblick(days, abTag = 14) {
  const f = { nap: [], bett: [], napGestern: [], bettGestern: [], napSchnitt: [], bettSchnitt: [] };
  const s = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (let i = abTag; i < s.length; i++) {
    const T = s[i], heute = T.date, bekannt = s.slice(0, i);
    if (T.refused || T.wake == null) continue;
    const vorige = bekannt.filter((d) => d.naps.length === T.naps.length && !d.refused);
    if (T.naps[0]) {
      const v = vorhersage([...bekannt, { ...T, naps: [], bed: null, bedEsb: null }], heute);
      if (v.naps[0]) f.nap.push(Math.abs(v.naps[0].start - T.naps[0].start));
      const g = [...vorige].reverse().find((d) => d.naps[0]); if (g) f.napGestern.push(Math.abs(g.naps[0].start - T.naps[0].start));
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
    bett: { n: f.bett.length, mae: mae(f.bett), in20: in20(f.bett), gestern: mae(f.bettGestern), gesternIn20: in20(f.bettGestern) },
  };
}
