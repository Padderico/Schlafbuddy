// Tests für das Modell – nur mit erfundenen Daten (echte Schlafdaten gehören nie ins öffentliche Repo).
// Start: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { merge, buildDays, vorhersage, esbPaare, addDays, fmt } from "../app/model.js";

const hm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
let nr = 0;
const ev = (typ, tag, m, extra = {}) => ({ id: `t${++nr}`, typ, t: `${m >= 1440 ? addDays(tag, 1) : tag}T${hm(m)}`, upd: 1, ...extra });
// Zufallszahlen reproduzierbar
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);

// Erfundenes Kind: Mittagsschlaf zur festen Uhrzeit (12:30) ODER nach festem Wachfenster (5 h).
function kind({ tage = 30, art = "uhr", esbEcht = false, start = "2026-01-01" } = {}) {
  const out = [];
  for (let i = 0; i < tage; i++) {
    const d = addDays(start, i), wake = 360 + Math.round(rnd() * 120);           // 5:00–7:00
    const nap = art === "uhr" ? 750 + Math.round(rnd() * 10) : wake + 300 + Math.round(rnd() * 10);
    const napEnd = nap + 100 + Math.round(rnd() * 10);
    const bed = napEnd + 330 + Math.round(rnd() * 10);
    out.push(ev("auf", d, wake), ev("nap", d, nap), ev("napende", d, napEnd));
    if (esbEcht) {
      // Sweet Spot: ESB nach 5:00–5:30 h Wachzeit dauert 10 min, sonst 35 min.
      const esbStart = napEnd + 300 + (i % 3) * 30;
      const dauer = esbStart - napEnd < 330 ? 10 : 35;
      out.push(ev("esb", d, esbStart, { fuer: "nacht" }), ev("nacht", d, esbStart + dauer));
    } else out.push(ev("nacht", d, bed));
  }
  return out;
}

test("merge: jüngste Änderung gewinnt, gelöschte bleiben als Grabstein", () => {
  const a = [{ id: "x", typ: "auf", t: "2026-01-01T07:00", upd: 1 }];
  const b = [{ id: "x", typ: "auf", t: "2026-01-01T06:40", upd: 2 }, { id: "y", typ: "nap", t: "2026-01-01T12:00", upd: 1, del: true }];
  const m = merge(a, b);
  assert.equal(m.length, 2);
  assert.equal(m.find((e) => e.id === "x").t, "2026-01-01T06:40");
  assert.equal(buildDays(m)[0].naps.length, 0, "gelöschter Mittagsschlaf zählt nicht");
});

test("buildDays: Einschlafen nach Mitternacht gehört zum Vortag", () => {
  const d = buildDays([ev("auf", "2026-01-01", 420), ev("nacht", "2026-01-01", 1460)]);
  assert.equal(d.length, 1);
  assert.equal(d[0].bed, 1460);
});

test("buildDays: ESB wird dem folgenden Einschlafen zugeordnet", () => {
  const d = buildDays([ev("auf", "2026-01-01", 420), ev("esb", "2026-01-01", 740, { fuer: "nap" }), ev("nap", "2026-01-01", 755), ev("napende", "2026-01-01", 860), ev("esb", "2026-01-01", 1160, { fuer: "nacht" }), ev("nacht", "2026-01-01", 1190)])[0];
  assert.equal(d.naps[0].esb, 740);
  assert.equal(d.naps[0].end, 860);
  assert.equal(d.bedEsb, 1160);
});

test("lernt 'Uhrzeit', wenn das Kind immer zur selben Zeit schläft", () => {
  const days = buildDays(kind({ art: "uhr" }));
  const v = vorhersage(days, "2026-01-31");
  assert.equal(v.naps[0].regel.regel, "uhr");
  assert.ok(Math.abs(v.naps[0].start - 755) <= 10, `Start ${fmt(v.naps[0].start)}`);
});

test("lernt 'Wachfenster', wenn das Kind nach fester Wachzeit schläft", () => {
  const days = buildDays([...kind({ art: "fenster" }), ev("auf", "2026-01-31", 330)]);
  const v = vorhersage(days, "2026-01-31");
  assert.ok(["fenster", "mix"].includes(v.naps[0].regel.regel), v.naps[0].regel.regel);
  assert.ok(Math.abs(v.naps[0].start - (330 + 305)) <= 15, `Start ${fmt(v.naps[0].start)}`);
});

test("ohne genug Tage gibt es keine erfundene Vorhersage", () => {
  const days = buildDays(kind({ tage: 3 }));
  const v = vorhersage(days, "2026-01-04");
  assert.equal(v.naps.length, 0);
  assert.equal(v.bett, null);
});

test("ESB-Empfehlung liegt immer vor dem vorhergesagten Einschlafen", () => {
  for (const esbEcht of [false, true]) {
    const days = buildDays(kind({ esbEcht }));
    const v = vorhersage(days, "2026-01-31");
    if (v.esb.nacht && v.esb.nacht.start != null) assert.ok(v.esb.nacht.start < v.bett.zeit, `ESB ${fmt(v.esb.nacht.start)} vs Bett ${fmt(v.bett.zeit)}`);
  }
});

test("Sweet Spot wird aus echt erfassten ESB-Starts gefunden", () => {
  const days = buildDays(kind({ esbEcht: true }));
  const v = vorhersage(days, "2026-01-31");
  assert.ok(v.esb.nacht.sweet, v.esb.nacht.text);
  assert.equal(v.esb.nacht.sweet.von, 300);
});

test("zurückgerechnete ESB-Starts (Import) zählen nicht für den Sweet Spot", () => {
  const e = kind({ esbEcht: true }).map((x) => (x.typ === "esb" ? { ...x, approx: true } : x));
  const days = buildDays(e);
  assert.ok(esbPaare(days, "2026-01-31", "nacht").every((p) => p.approx));
  const v = vorhersage(days, "2026-01-31");
  assert.equal(v.esb.nacht.sweet, null);
  assert.ok(v.esb.nacht.lernt);
});

test("Mittagsschlaf verweigert → abends früher", () => {
  const base = kind({ art: "uhr" });
  const normal = vorhersage(buildDays([...base, ev("auf", "2026-01-31", 400)]), "2026-01-31");
  const ohne = vorhersage(buildDays([...base, ev("auf", "2026-01-31", 400), ev("verweigert", "2026-01-31", 720)]), "2026-01-31");
  assert.ok(ohne.bett.zeit < normal.bett.zeit, `${fmt(ohne.bett.zeit)} < ${fmt(normal.bett.zeit)}`);
  assert.equal(ohne.naps.length, 0);
});

test("eingetragene Zeiten ersetzen die Schätzung", () => {
  const days = buildDays([...kind({ art: "uhr" }), ev("auf", "2026-01-31", 400), ev("nap", "2026-01-31", 800)]);
  const v = vorhersage(days, "2026-01-31");
  assert.equal(v.naps[0].start, 800);
  assert.ok(v.naps[0].istStart);
});

test("ESB für die Nacht nach Mitternacht gehört zum Vortag", () => {
  const d = buildDays([ev("auf", "2026-01-01", 420), ev("esb", "2026-01-01", 1450, { fuer: "nacht" }), ev("nacht", "2026-01-01", 1475)]);
  assert.equal(d.length, 1);
  assert.equal(d[0].bedEsb, 1450);
});
