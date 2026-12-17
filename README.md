# Schlafbuddy

Kleine Web-App (PWA) zum Eintragen des Kinderschlafs, mit einer lernenden Vorhersage für Aufwachen, Mittagsschlaf, Abendschlaf und den besten Moment für die Einschlafbegleitung (ESB).

- **Eintragen:** große Knöpfe – Aufgewacht, ESB startet, Eingeschlafen (Mittag/Nacht), Kein Mittagsschlaf. Beim Mittagsschlaf wird der Ort mitgetippt: zu Hause, Oma & Opa, Kinderwagen, Buggy, Auto. Alles nachträglich änderbar.
- **Heute:** der Tag als Band von 5 bis 22 Uhr (geschlafen, geplant, jetzt), dazu eine Zeitleiste und „Zuletzt geschlafen“ (letzte Nacht, letzter Mittagsschlaf mit Ort).
- **Lernen:** Für jede Vorhersage werden einfache Regeln rückblickend geprüft (feste Uhrzeit, feste Wachzeit, Mischung), jeweils auch mit einem Faktor: Nachtschlaf, Mittagsschlaf insgesamt, Aufwachzeit, Einschlafen am Vorabend. Gewählt wird die einfachste Variante, die höchstens 3 min schlechter trifft als die beste. Jüngere Tage zählen stärker (Halbwertszeit 10 Tage).
- **Ort:** Die Dauer des Mittagsschlafs wird je Ort gelernt (ab 5 Beispielen), sonst je Gruppe (zu Hause/Oma & Opa oder unterwegs). Ohne Ort, aber mit ESB, wird „zu Hause“ angenommen. Nach einem kurzen Schlaf unterwegs am Vormittag wird ein mögliches Nickerchen am Nachmittag gezeigt, wenn das an ähnlichen Tagen oft so war.
- **ESB:** Aus echt erfassten ESB-Starts wird gesucht, nach welcher Wachzeit das Einschlafen am schnellsten geht (ab 15 Abenden).
- **Darstellung:** abends ab 19 Uhr dunkel, damit es im Kinderzimmer nicht blendet. Schriften: Literata und Atkinson Hyperlegible Next (beide SIL Open Font License, liegen in `app/fonts`).

## Daten

Die App selbst ist öffentlich und enthält **keine** persönlichen Daten. Die Einträge liegen in einem privaten Repo (`schlaf.json`, eine Zeile je Ereignis); jedes Handy braucht dafür einen fein eingeschränkten GitHub-Schlüssel (nur dieses Repo, Contents: Read and write). Weitere Handys werden per QR-Code verbunden. Offline-Einträge werden beim nächsten Netz abgeglichen; gleichzeitige Änderungen von zwei Handys werden zusammengeführt.

## Entwicklung

```
npm test                        # Modell-Tests (nur erfundene Daten)
node tools/datenschutz.mjs .    # Datenschutz-Prüfung (mit SCHLAF_NAMEN)
npx serve app                   # lokal ansehen
```
