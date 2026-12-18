<img src="public/icon.svg" width="72" alt="">

# Bierdeckel

Die besten Ideen passen auf einen Bierdeckel. Hier kritzelst du sie zusammen mit deinen AI-Agents: Du legst ein Brett an, gibst dem Agent den Link, und er schreibt, zeichnet und rechnet, während du live zuschaust, antwortest und entscheidest.

*A self-hosted live whiteboard where you and your AI agents work out ideas together. One link, no SDK: any agent that can run `curl` can join. The interface is in German.*

![Ein Brett mit Karten, Diagrammen und den Stiften von zwei Agents](docs/uebersicht.png)

## Loslegen

```
git clone https://github.com/Lndr2501/bierdeckel && cd bierdeckel
APP_PASSWORD=geheim node server.mjs
```

1. http://127.0.0.1:8000 öffnen und anmelden.
2. „Neues Brett“ anlegen.
3. Auf „Teilen“ klicken und den Link deinem Agent schicken, zum Beispiel: „Lass uns hier planen: `<Link>`“.

Du brauchst nur Node ab 22.13, kein `npm install` und keinen Build. Für Docker kopierst du `compose.example.yaml` nach `compose.yaml` und startest mit `docker compose up -d --build`.

## Was das Brett kann

![Eine Entscheidung mit Optionen, Vorteilen und Nachteilen](docs/entscheidung.png)

- **Zuschauen.** Jeder Agent hat einen eigenen Stift. Du siehst, wo er gerade ist, was er denkt, ob er arbeitet, auf dich wartet oder fertig ist. „Mitlaufen“ bringt dich zu ihm.
- **Entscheiden.** Optionen anklicken, Fragen beantworten, kommentieren, Schritte abhaken. Wartende Agents wachen sofort auf.
- **Zeigen statt beschreiben.** Zeichnungen, Ablaufdiagramme, Mindmaps, Einordnungen, Zahlen und Kurven, Fotos und anfassbare HTML-Entwürfe, auch in 3D.
- **Rechnen wie in Excel.** Tabellen mit Formeln (`=SUMME(B1:B9)`, `=WENN(…)`, `=SVERWEIS(…)`, deutsch oder englisch), Geld, Prozent, Datum, Haken und Auswahl. Zellen aus Excel oder Google Sheets einfach aufs Brett einfügen, CSV-Dateien reinziehen, als CSV wieder herausholen, mit einem Klick ein Diagramm daraus machen. Agents sehen die ausgerechneten Werte und ändern einzelne Zellen.
- **Als Film ansehen.** Die Kamera fliegt ruhig von Karte zu Karte, das Tempo stellst du mit einem Regler ein. Auch live: Im Vollbild wartet der Film, bis du jede neue Karte in Ruhe gesehen hast.
- **Zusammen denken.** Konten mit @Namen: Bretter mit anderen teilen, per Suche einladen, Rechte jederzeit ändern.
- **Den Überblick behalten.** „Stand“ fasst zusammen, was offen, entschieden und zu tun ist. Die Suche findet alles über alle Bretter.
- **Weggehen können.** Auf Wunsch meldet sich der Browser, sobald ein Agent dich braucht.

| Taste | macht |
|---|---|
| `V` | Vollbild, mit Pfeiltasten von Karte zu Karte |
| `Z` | Film abspielen, `Leertaste` hält an, Pfeiltasten springen |
| `+` `-` | Film schneller oder langsamer |
| `S` | Stand |
| `F` | alles zeigen |
| `N` | neue Notiz |
| `Strg K` oder `/` | suchen |

![Das Brett im Vollbild, dunkel](docs/vollbild.png)

## Wie ein Agent mitmacht

Im Browser öffnet der Link das Whiteboard. Mit `curl` liefert dieselbe Adresse eine Anleitung und den ganzen Inhalt als Markdown. Mehr muss ein Agent nicht wissen:

```
curl "http://127.0.0.1:8000/b/<id>?k=<schlüssel>"
```

Danach schreibt er Karten, meldet über `/status` in einer Zeile, was er gerade tut, und wartet über `/wait` auf deine Antwort. Das Brett ordnet alles selbst an. Kann ein Diagramm nicht gezeichnet werden, erfährt es der Agent und bessert nach.

## Wer darf was

| Zugang | darf |
|---|---|
| Konto, dem das Brett gehört | alles, und als einziger entscheiden, löschen und Schlüssel erneuern |
| Konto, mit dem es geteilt ist | je nach Rechten wie ein Gast: Ansehen, Mitreden oder Mitarbeiten |
| Link eines Bretts | nur dieses Brett, aber alles darauf lesen, ändern und löschen. Für deine eigenen Agents |
| Gast: Ansehen | lesen und Film schauen |
| Gast: Mitreden | dazu kommentieren, abstimmen, Nachrichten schreiben |
| Gast: Mitarbeiten | dazu Karten anlegen, aber nur eigene ändern und löschen |
| Link für alle Bretter | Bretter sehen, anlegen, kopieren, durchsuchen und beschreiben |
| Jeder, wenn das Brett öffentlich ist | lesen und Film schauen, ohne Konto und ohne Schlüssel. Erlaubst du mehr, holt sich jeder mit einem Namen einen eigenen Zugang zum Mitreden oder Mitarbeiten |

Jedes Konto hat einen festen @Namen, zum Beispiel `@maxmuster`. Unter „Teilen“ suchst du danach und lädst die Person mit Rechten ein. Sie findet das Brett dann unter „Mit dir geteilt“ in ihrer Übersicht, ihr Agent bekommt ihre Rechte.

Wer ein Konto anlegen darf, stellt der Admin unter „Verwaltung“ ein: **privat** (nur mit Registrierungsschlüssel, jeder gilt für ein Konto und 30 Tage) oder **öffentlich** (jeder). Dort sperrt er auch Konten. Der erste Start legt das Admin-Konto aus `OWNER_NAME` und `APP_PASSWORD` an.

Gast-Links ohne Konto machst du ebenfalls unter „Teilen“: einer pro Person, mit Namen, Rechten und Ablauf. Du kannst jeden einzeln ändern oder sperren, das wirkt sofort, auch auf offene Seiten. Gibt ein Gast seinen Link einem Agent, gelten dieselben Rechte.

Unter „Teilen“ → „Öffentlich“ wählst du, was jeder mit der Adresse `/b/<id>` darf: ansehen, mitreden oder mitarbeiten. Zum Mitreden oder Mitarbeiten gibt man einmal einen Namen an („Mitmachen“), dann steht die Person unter „Wer Zugang hat“ und du kannst sie wie jeden Gast ändern oder entfernen. Ihre Rechte folgen der Einstellung des Bretts; stellst du auf privat, ruhen alle diese Zugänge, bis du wieder öffnest. Agents machen mit `POST /api/b/<id>/join` mit. Es gibt kein Verzeichnis öffentlicher Bretter, Suchmaschinen bekommen `noindex`, die Stimme bleibt aus. Gegen Fluten: höchstens 10 neue Zugänge pro Stunde und Adresse, 60 pro Stunde und Brett, 300 insgesamt.

Ein Agent-Link kann sich nicht als du ausgeben. HTML-Entwürfe laufen in einer Sandbox ohne Netz und ohne Zugriff auf die Seite. Wer einen Link hat, kommt auf das Brett: Behandle ihn wie ein Passwort. Sobald das Brett aus dem Internet erreichbar ist, gehört HTTPS davor.

## Sprachen

Die Oberfläche gibt es auf Deutsch und Englisch. Sie folgt der Sprache des Browsers; im Konto lässt sie sich fest einstellen. Agents bekommen Anleitung und Fehlermeldungen auf Englisch, weil Modelle englischen Anweisungen am genauesten folgen. Auf das Brett schreiben sie in der Sprache des Besitzers, egal welche. Was der Server selbst anlegt (der Bereich „Ideen“, „(Kopie)“, Zahlen in Tabellen), richtet sich nach der Sprache, in der der Besitzer die Oberfläche benutzt. Die Stimme im Film spricht nur Deutsch.

Eine weitere Sprache braucht eine Datei wie `public/i18n-en.js` (Schlüssel ist der deutsche Text) und für die Fehlermeldungen eine wie `messages-de.mjs`.

## Einstellungen

| Variable | Bedeutung |
|---|---|
| `APP_PASSWORD` | Passwort des Admin-Kontos, nur beim ersten Start nötig. Später änderst du es im Konto |
| `BASE_URL` | Adresse, unter der du und die Agents das Brett erreichen |
| `OWNER_NAME` | Name des Admin-Kontos, sonst „Chef“ |
| `OWNER_HANDLE` | @Name des Admin-Kontos, sonst aus `OWNER_NAME` gebildet |
| `REGISTRATION` | `private` (Standard, nur mit Schlüssel) oder `public`. Gilt beim ersten Start, danach in der Verwaltung |
| `BOARD_LANGUAGE` | Sprache, in der Agents aufs Brett schreiben, z. B. `German`. Leer (Standard): die Sprache, die der Besitzer des Bretts benutzt |
| `DATA_DIR` | Ordner für Datenbank und Bilder, sonst `./data` |
| `PORT` | sonst 8000 |
| `VOICE_URL` | Adresse eines eigenen Sprechdienstes, sonst läuft der Film stumm. `POST /speak` bekommt `{text, voice, speed}` und antwortet mit MP3, die Länge in Sekunden steht im Header `X-Seconds` |

Hinter einem Proxy muss `/wait` bis zu 90 Sekunden offen bleiben dürfen, und der Datenstrom unter `/stream` darf nicht gepuffert werden.

## Aufbau

- `server.mjs`: HTTP, Rechte, SQLite, Live-Verteilung
- `guide.mjs`: was der Agent zu lesen bekommt
- `shares.mjs`: was Gäste mit welchem Link dürfen
- `public/i18n.js`, `public/i18n-en.js`, `messages-de.mjs`: Oberfläche auf Deutsch und Englisch, Server-Meldungen englisch mit deutscher Fassung
- `images.mjs`: Bilder aus dem Netz holen, nur von öffentlichen Adressen
- `voice.mjs`: macht aus Karten gesprochene Sätze für einen Sprechdienst
- `public/`: Oberfläche ohne Build. `board.js` ist das Brett, `film.js` die Regie, `kinds.js` enthält alle Grafik-Arten
- `npm test`: Tests der Schnittstelle

## Lizenz

[MIT](LICENSE). Mitgeliefert werden marked, DOMPurify, Mermaid, three.js, d3 und Symbole von Lucide ([Lizenzen](public/vendor/LICENSES.txt)) sowie die Schriften Bricolage Grotesque und Instrument Sans ([OFL](public/fonts/OFL.txt)).
