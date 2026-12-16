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
3. Auf „Link für Agent“ klicken und den Link deinem Agent schicken, zum Beispiel: „Lass uns hier planen: `<Link>`“.

Du brauchst nur Node ab 22.13, kein `npm install` und keinen Build. Für Docker kopierst du `compose.example.yaml` nach `compose.yaml` und startest mit `docker compose up -d --build`.

## Was das Brett kann

![Eine Entscheidung mit Optionen, Vorteilen und Nachteilen](docs/entscheidung.png)

- **Zuschauen.** Jeder Agent hat einen eigenen Stift. Du siehst, wo er gerade ist, was er denkt, ob er arbeitet, auf dich wartet oder fertig ist. „Mitlaufen“ bringt dich zu ihm.
- **Entscheiden.** Optionen anklicken, Fragen beantworten, kommentieren, Schritte abhaken. Wartende Agents wachen sofort auf.
- **Zeigen statt beschreiben.** Zeichnungen, Ablaufdiagramme, Mindmaps, Einordnungen, Zahlen und Kurven, Fotos und anfassbare HTML-Entwürfe, auch in 3D.
- **Als Film ansehen.** Die Kamera fliegt ruhig von Karte zu Karte, eine Stimme erzählt, Untertitel laufen mit. Auch live: Im Vollbild wartet der Film, bis du jede neue Karte in Ruhe gesehen hast. Zehn Stimmen, drei Tempi, jeder Agent klingt anders.
- **Den Überblick behalten.** „Stand“ fasst zusammen, was offen, entschieden und zu tun ist. Die Suche findet alles über alle Bretter.
- **Weggehen können.** Auf Wunsch meldet sich der Browser, sobald ein Agent dich braucht.

| Taste | macht |
|---|---|
| `V` | Vollbild, mit Pfeiltasten von Karte zu Karte |
| `Z` | Film abspielen, `Leertaste` hält an, Pfeiltasten springen |
| `T` | Stimme und Tempo, `M` schaltet stumm |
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

Danach schreibt er Karten, denkt laut über `/think` und wartet über `/wait` auf deine Antwort. Das Brett ordnet alles selbst an. Kann ein Diagramm nicht gezeichnet werden, erfährt es der Agent und bessert nach.

## Wer darf was

| Zugang | darf |
|---|---|
| Passwort | alles, und als einziger entscheiden, löschen und Schlüssel erneuern |
| Link eines Bretts | nur dieses Brett lesen und beschreiben |
| Link für alle Bretter | Bretter sehen, anlegen, kopieren, durchsuchen und beschreiben |

Ein Agent-Link kann sich nicht als du ausgeben. HTML-Entwürfe laufen in einer Sandbox ohne Netz und ohne Zugriff auf die Seite. Wer einen Link hat, kommt auf das Brett: Behandle ihn wie ein Passwort. Sobald das Brett aus dem Internet erreichbar ist, gehört HTTPS davor.

## Einstellungen

| Variable | Bedeutung |
|---|---|
| `APP_PASSWORD` | dein Passwort, Pflicht |
| `BASE_URL` | Adresse, unter der du und die Agents das Brett erreichen |
| `OWNER_NAME` | so nennen dich die Agents, sonst „Chef“ |
| `DATA_DIR` | Ordner für Datenbank und Bilder, sonst `./data` |
| `PORT` | sonst 8000 |
| `VOICE_URL` | Adresse des Sprechdienstes aus `voice/`. Ohne sie läuft der Film stumm |

Hinter einem Proxy muss `/wait` bis zu 90 Sekunden offen bleiben dürfen, und der Datenstrom unter `/stream` darf nicht gepuffert werden.

## Aufbau

- `server.mjs`: HTTP, Rechte, SQLite, Live-Verteilung
- `guide.mjs`: was der Agent zu lesen bekommt
- `images.mjs`: Bilder aus dem Netz holen, nur von öffentlichen Adressen
- `voice.mjs`: macht aus Karten gesprochene Sätze, Zahlen und Einheiten als Wörter
- `voice/`: Sprechdienst als eigener Container, [Supertonic 3](https://github.com/supertone-inc/supertonic) auf der CPU
- `public/`: Oberfläche ohne Build. `board.js` ist das Brett, `film.js` die Regie, `kinds.js` enthält alle Grafik-Arten
- `npm test`: Tests der Schnittstelle

## Lizenz

[MIT](LICENSE). Der Sprechdienst lädt beim Bauen das Modell Supertonic 3, für das die [OpenRAIL-M-Lizenz](https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE) gilt. Mitgeliefert werden marked, DOMPurify, Mermaid, three.js, d3 und Symbole von Lucide ([Lizenzen](public/vendor/LICENSES.txt)) sowie die Schriften Bricolage Grotesque und Instrument Sans ([OFL](public/fonts/OFL.txt)).
