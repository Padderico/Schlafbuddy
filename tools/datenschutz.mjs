// Datenschutz-Wächter: Das öffentliche Repo darf weder Namen noch echte Schlafdaten enthalten.
// SCHLAF_NAMEN (GitHub-Secret, kommagetrennt) enthält die Namen, die nirgends auftauchen dürfen.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const namen = (process.env.SCHLAF_NAMEN || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const AUSLASSEN = new Set([".git", "node_modules"]);
const fehler = [];

function dateien(dir) {
  return readdirSync(dir).flatMap((f) => {
    if (AUSLASSEN.has(f)) return [];
    const p = join(dir, f);
    return statSync(p).isDirectory() ? dateien(p) : [p];
  });
}

for (const p of dateien(process.argv[2] || ".")) {
  if (/\.(png|jpg|gif|webp|ico|woff2?)$/i.test(p)) continue;
  const text = readFileSync(p, "utf8"), klein = text.toLowerCase();
  for (const n of namen) if (klein.includes(n)) fehler.push(`${p}: enthält einen geschützten Namen`);
  // Echte Daten erkennt man an vielen Ereignissen mit Zeitstempel – Tests erzeugen ihre Daten zur Laufzeit.
  const treffer = text.match(/"t"\s*:\s*"\d{4}-\d\d-\d\dT\d\d:\d\d"/g) || [];
  if (treffer.length > 20) fehler.push(`${p}: sieht nach echten Schlafdaten aus (${treffer.length} Zeitstempel)`);
  if (/github_pat_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,}/.test(text)) fehler.push(`${p}: enthält einen GitHub-Schlüssel`);
}

if (!namen.length) console.log("Hinweis: SCHLAF_NAMEN ist nicht gesetzt – Namensprüfung übersprungen.");
if (fehler.length) { console.error("Datenschutz-Prüfung fehlgeschlagen:\n" + fehler.join("\n")); process.exit(1); }
console.log("Datenschutz-Prüfung bestanden.");
