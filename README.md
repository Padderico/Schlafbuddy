# Schlafbuddy

Kleine Web-App (PWA) zum Eintragen des Kinderschlafs, mit einer lernenden Vorhersage für Mittagsschlaf, Abendschlaf und den besten Moment für die Einschlafbegleitung (ESB).

- **Eintragen:** große Knöpfe – Aufgewacht, ESB startet, Eingeschlafen (Mittag/Nacht), Kein Mittagsschlaf. Alles nachträglich änderbar.
- **Lernen:** Für jede Vorhersage werden drei einfache Regeln (feste Uhrzeit, feste Wachzeit, Mischung) rückblickend geprüft; die beste gewinnt. Jüngere Tage zählen stärker (Halbwertszeit 10 Tage).
- **ESB:** Aus echt erfassten ESB-Starts wird gesucht, nach welcher Wachzeit das Einschlafen am schnellsten geht (ab 15 Abenden).

## Daten

Die App selbst ist öffentlich und enthält **keine** persönlichen Daten. Die Einträge liegen in einem privaten Repo (`schlaf.json`, eine Zeile je Ereignis); jedes Handy braucht dafür einen fein eingeschränkten GitHub-Schlüssel (nur dieses Repo, Contents: Read and write). Weitere Handys werden per QR-Code verbunden. Offline-Einträge werden beim nächsten Netz abgeglichen; gleichzeitige Änderungen von zwei Handys werden zusammengeführt.

## Entwicklung

```
npm test                        # Modell-Tests (nur erfundene Daten)
node tools/datenschutz.mjs .    # Datenschutz-Prüfung (mit SCHLAF_NAMEN)
npx serve app                   # lokal ansehen
```
