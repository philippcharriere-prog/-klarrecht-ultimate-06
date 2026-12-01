# Klarrecht Ultimate 6.0 – Netlify + Neon

## Enthalten
- `public/index.html`: neue responsive Oberfläche (Mandantenanmeldung, Fälle, Shop, Wallet, Inventar, Firmenkonto, Gehälter, Belege, Profil, Nachrichten, Statistik).
- `netlify/functions/api.mjs`: bestehendes Backend 5.1, unverändert übernommen.
- `netlify/functions/v6.mjs`: zusätzliche API-Endpunkte und Tabellen, keine Löschung bestehender Tabellen.
- `netlify/functions/weekly-payroll.mjs`: automatische virtuelle Auszahlung montags 08:00 UTC (09:00/10:00 Deutschland je nach Sommerzeit).
- `netlify.toml`: Weiterleitungen und geplanter Wochenjob.

## Installation
1. VORHER Neon-Datenbankbackup/Snapshot anlegen. Nicht direkt auf Produktion ohne Test deployen.
2. ZIP entpacken und den gesamten Ordner als Git-Repository nach Netlify deployen (Netlify Build/Functions benötigen eine Build-Umgebung; ein reiner statischer Drag-and-drop-Upload reicht nicht für Serverfunktionen).
3. Netlify-Umgebungsvariablen `DATABASE_URL` und `JWT_SECRET` (mindestens 32 zufällige Zeichen) aus bisheriger Installation übernehmen. Geheimnisse niemals im Frontend speichern.
4. npm install und Deployment ausführen. Bestehende Konten können sich mit denselben Zugangsdaten anmelden. Nur falls die DB neu ist, die bestehende `/api/setup`-Ersteinrichtung verwenden.
5. Testen: Registrierung, Login, Konten, Shop, Wochenlohn, Belege, Fälle, Berechtigungen. Der Zeitplan wird nur auf produktiven Netlify-Deployments automatisch ausgeführt.
6. Die bestehende 5.1-Oberfläche ist nicht im Ausgangsmaterial enthalten. Deshalb ist die Oberfläche für 6.0 neu erstellt, und die älteren Backend-Endpunkte bleiben verfügbar.

## Wichtige Grenzen
- Credits sind Spielgeld. Keine echten Überweisungen oder steuerlich/rechtlich gültigen Gehaltsabrechnungen.
- Benachrichtigungen sind IN-APP-Pings, keine Push-Nachrichten an gesperrte/geschlossene Geräte.
- Die 50 Shopartikel sind virtuelle Inventargegenstände, ohne Grafik-Assets oder Roblox-Integration.
- Das automatische Gehalt wird nur ausgezahlt, wenn das virtuelle Firmenkonto ausreichend gedeckt ist; pro Mitarbeiter und ISO-Woche maximal einmal.
- Ein erstellter Beleg ist eine digitale Buchungsnotiz, kein PDF.
- Produktivbetrieb erfordert Test und ggf. weitere Härtung: Rate Limits, Monitoring, Backup/Restore, E-Mail-Verifizierung, Schutz vor missbräuchlicher Registrierung.
- Die 5.1-Bestandteile bleiben erhalten, aber die neue Oberfläche bildet nicht sämtliche bisherigen 5.1-Menüs ab.

## 30 zusätzliche Erweiterungen (umgesetzt in 6.0)
1 Mandanten-Selbstregistrierung; 2 rollenbasierter Login; 3 persönliche Wallets; 4 Firmenwallet; 5 Guthabenaufladung Leitung; 6 direkte Gutschriften; 7 Nutzerüberweisungen; 8 Firmenüberweisungen; 9 Transaktionshistorie; 10 Firmenhistorie; 11 50-Artikel-Katalog; 12 Artikelsuche; 13 Shopkauf; 14 Inventar; 15 Favoriten; 16 Mandantenfallmeldung; 17 Vergütungsfeld; 18 Fallstatus; 19 Fallnotizen; 20 Fallbenachrichtigung; 21 wöchentliche Gehaltskonfiguration; 22 automatische Auszahlung; 23 einmal pro Woche Schutz; 24 In-App-Gehalts-Ping; 25 Gehaltsbelege; 26 Auszahlungsverlauf; 27 Profile; 28 Ankündigungen; 29 Feedback; 30 Leitungsstatistik.
