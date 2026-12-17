// Tests für das Modell – nur mit erfundenen Daten (echte Schlafdaten gehören nie ins öffentliche Repo).
// Start: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { merge, buildDays, vorhersage, esbPaare, addDays, fmt, dauer, zuletzt, dauerJeOrt } from "../app/model.js";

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

/* ---------- Version 2: Ort, Faktoren, Nachtschlaf ---------- */

// Erfundenes Kind mit Ort: zu Hause schläft es 2 h, im Auto 40 min.
function kindMitOrt({ tage = 30, start = "2026-03-01", autoAlle = 4 } = {}) {
  const out = [];
  for (let i = 0; i < tage; i++) {
    const d = addDays(start, i), wake = 400 + Math.round(rnd() * 40);
    const auto = i % autoAlle === 0, nap = 740 + Math.round(rnd() * 20), lang = auto ? 40 : 120;
    out.push(ev("auf", d, wake), ev("nap", d, nap, { ort: auto ? "auto" : "zuhause" }), ev("napende", d, nap + lang + Math.round(rnd() * 6)), ev("nacht", d, 1180 + Math.round(rnd() * 10)));
  }
  return out;
}

test("Ort: im Auto wird ein kürzerer Mittagsschlaf erwartet als zu Hause", () => {
  const base = kindMitOrt();
  const heute = "2026-03-31";
  const auto = vorhersage(buildDays([...base, ev("auf", heute, 410), ev("nap", heute, 745, { ort: "auto" })]), heute);
  const daheim = vorhersage(buildDays([...base, ev("auf", heute, 410), ev("nap", heute, 745, { ort: "zuhause" })]), heute);
  assert.ok(Math.abs(auto.naps[0].ende - (745 + 42)) <= 12, `Auto bis ${fmt(auto.naps[0].ende)}`);
  assert.ok(Math.abs(daheim.naps[0].ende - (745 + 122)) <= 12, `zu Hause bis ${fmt(daheim.naps[0].ende)}`);
  assert.equal(auto.naps[0].dauerRegel.quelle, "ort");
});

test("Ort: unbekannter Ort (Oma & Opa) nimmt die ruhige Gruppe, nicht unterwegs", () => {
  const heute = "2026-03-31";
  const v = vorhersage(buildDays([...kindMitOrt(), ev("auf", heute, 410), ev("nap", heute, 745, { ort: "grosseltern" })]), heute);
  assert.equal(v.naps[0].dauerRegel.quelle, "gruppe");
  assert.ok(v.naps[0].ende - 745 > 90, `${dauer(v.naps[0].ende - 745)}`);
});

test("Ort: 'bett' aus dem Import zählt als zu Hause, ohne Ort mit ESB wird zu Hause vermutet", () => {
  const d = buildDays([ev("auf", "2026-01-01", 420), ev("nap", "2026-01-01", 700, { ort: "bett" }), ev("napende", "2026-01-01", 800),
    ev("esb", "2026-01-01", 940, { fuer: "nap" }), ev("nap", "2026-01-01", 950), ev("napende", "2026-01-01", 990)])[0];
  assert.equal(d.naps[0].wo, "zuhause"); assert.equal(d.naps[0].vermutet, false);
  assert.equal(d.naps[1].wo, "zuhause"); assert.equal(d.naps[1].vermutet, true);
  assert.equal(d.tagschlaf, 140);
});

test("Nachtschlaf: vom Einschlafen am Vorabend bis zum Aufwachen", () => {
  const d = buildDays([ev("nacht", "2026-01-01", 1185), ev("auf", "2026-01-02", 405)]);
  assert.equal(d[1].vorabend, -255);
  assert.equal(d[1].nacht, 660);
  const z = zuletzt(d, "2026-01-02");
  assert.equal(z.nacht.dauer, 660);
});

test("Faktor: lernt, dass ein langer Mittagsschlaf das Einschlafen nach hinten schiebt", () => {
  const out = [];
  for (let i = 0; i < 30; i++) {
    const d = addDays("2026-05-01", i), wake = 410 + Math.round(rnd() * 10), lang = 60 + (i * 37) % 100;   // 60–160 min
    const bed = 1170 + Math.round((lang - 110) * 0.5) + Math.round(rnd() * 4);
    out.push(ev("auf", d, wake), ev("nap", d, 750), ev("napende", d, 750 + lang), ev("nacht", d, bed));
  }
  const heute = "2026-05-31";
  const kurz = vorhersage(buildDays([...out, ev("auf", heute, 410), ev("nap", heute, 750), ev("napende", heute, 810)]), heute);
  const lang = vorhersage(buildDays([...out, ev("auf", heute, 410), ev("nap", heute, 750), ev("napende", heute, 910)]), heute);
  assert.equal(kurz.bett.regel.faktor, "tagschlaf", kurz.bett.regel.varianten.map((v) => `${v.name} ${v.fehler}`).join(", "));
  assert.ok(lang.bett.zeit - kurz.bett.zeit >= 35, `${fmt(kurz.bett.zeit)} → ${fmt(lang.bett.zeit)}`);
});

test("Faktor: ohne echten Zusammenhang bleibt es bei der einfachen Regel", () => {
  const days = buildDays(kind({ art: "uhr" }));
  const v = vorhersage(days, "2026-01-31");
  assert.equal(v.naps[0].regel.faktor, null);
  assert.equal(v.bett.regel.faktor, null);
});

test("Nach kurzem Schlaf im Auto am Vormittag: Nickerchen am Nachmittag als Möglichkeit", () => {
  const out = [];
  for (let i = 0; i < 20; i++) {
    const d = addDays("2026-07-01", i), auto = i % 3 === 0;
    out.push(ev("auf", d, 400));
    if (auto) out.push(ev("nap", d, 640, { ort: "auto" }), ev("napende", d, 680), ev("nap", d, 900, { ort: "kinderwagen" }), ev("napende", d, 940));
    else out.push(ev("nap", d, 740, { ort: "zuhause" }), ev("napende", d, 860));
    out.push(ev("nacht", d, 1180));
  }
  const heute = "2026-07-21";
  const v = vorhersage(buildDays([...out, ev("auf", heute, 400), ev("nap", heute, 640, { ort: "auto" }), ev("napende", heute, 680)]), heute);
  const n = v.naps.find((x) => x.nickerchen);
  assert.ok(n, "Nickerchen erwartet");
  assert.ok(Math.abs(n.start - 900) <= 10, fmt(n.start));
  const daheim = vorhersage(buildDays([...out, ev("auf", heute, 400), ev("nap", heute, 740, { ort: "zuhause" }), ev("napende", heute, 860)]), heute);
  assert.ok(!daheim.naps.some((x) => x.nickerchen));
});

test("Eingetragene Mittagsschläfe über die übliche Zahl hinaus werden gezeigt", () => {
  const heute = "2026-01-31";
  const v = vorhersage(buildDays([...kind({ art: "uhr" }), ev("auf", heute, 400), ev("nap", heute, 600), ev("napende", heute, 630), ev("nap", heute, 900), ev("napende", heute, 960)]), heute);
  assert.equal(v.naps.length, 2);
  assert.ok(v.naps.every((n) => n.istEnde));
});

test("Nach dem Einschlafen: Aufwachen morgen wird geschätzt", () => {
  const heute = "2026-01-31";
  const v = vorhersage(buildDays([...kind({ art: "uhr" }), ev("auf", heute, 400), ev("nap", heute, 750), ev("napende", heute, 860), ev("nacht", heute, 1190)]), heute);
  assert.ok(v.morgen && v.morgen.nacht > 480 && v.morgen.nacht < 840, JSON.stringify(v.morgen));
});

test("dauerJeOrt sortiert nach Dauer und zählt vermutete Orte", () => {
  const days = buildDays(kindMitOrt());
  const d = dauerJeOrt(days, "2026-03-31");
  assert.equal(d[0].wo, "zuhause"); assert.equal(d[d.length - 1].wo, "auto");
});
