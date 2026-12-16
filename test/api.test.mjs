import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import http from 'node:http'
import { isPublic } from '../images.mjs'
import { narrate, spoken } from '../voice.mjs'

// 2 × 3 Pixel großes, gültiges PNG
const chunk = (type, data) => {
	const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
	out.writeUInt32BE(data.length, 0)
	body.copy(out, 4)
	out.writeUInt32BE(crc32(body), body.length + 4)
	return out
}
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 0, 0, 0, 0])), chunk('IDAT', deflateSync(Buffer.alloc(9))), chunk('IEND', Buffer.alloc(0))])

const PORT = 18900 + Math.floor(Math.random() * 500)
const B = `http://127.0.0.1:${PORT}`
// Sprechdienst zum Testen: merkt sich, was er sagen soll.
const heard = []
const voice = http.createServer(async (req, res) => {
	let text = ''
	for await (const part of req) text += part
	heard.push(JSON.parse(text))
	res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'X-Seconds': '2.5' }).end('ton')
})
await new Promise(r => voice.listen(0, '127.0.0.1', r))
const proc = spawn(process.execPath, ['server.mjs'], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, PORT, BASE_URL: B, APP_PASSWORD: 'geheim', OWNER_NAME: 'Mia', VOICE_URL: `http://127.0.0.1:${voice.address().port}`, TMPDIR: mkdtempSync(path.join(tmpdir(), 'stimme-')), DATA_DIR: mkdtempSync(path.join(tmpdir(), 'db-')) }, stdio: ['ignore', 'ignore', 'inherit'] })
test.after(() => { proc.kill(); voice.close() })

let cookie, id, key
const owner = (p, method = 'GET', body) => fetch(B + p, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
const agent = (p, method = 'GET', body, name = 'Claude') => fetch(`${B}/api/b/${id}${p}`, { method, headers: { Authorization: `Bearer ${key}`, 'X-Agent': name }, body: body && JSON.stringify(body) })
const json = async r => ({ status: (r = await r).status, ...(await r.json()) })

test('Start, Anmeldung, Brett', async () => {
	for (let i = 0; i < 50; i++) { try { await fetch(`${B}/api/health`); break } catch { await new Promise(r => setTimeout(r, 100)) } }
	assert.equal((await fetch(`${B}/api/boards`)).status, 401)
	assert.equal((await fetch(`${B}/api/login`, { method: 'POST', body: '{"password":"falsch"}' })).status, 401)
	const r = await fetch(`${B}/api/login`, { method: 'POST', body: '{"password":"geheim"}' })
	cookie = r.headers.get('set-cookie').split(';')[0]
	const b = await json(owner('/api/boards', 'POST', { title: 'Test', goal: 'Ziel' }))
	id = b.id
	key = new URL(b.link).searchParams.get('k')
	assert.equal((await fetch(`${B}/api/boards`, { headers: { Authorization: `Bearer ${key}` } })).status, 401, 'Brett-Schlüssel öffnet nicht alle Bretter')
})

test('Link: Anleitung für curl, Seite für Browser', async () => {
	const md = await (await fetch(`${B}/b/${id}?k=${key}`)).text()
	assert.match(md, /du brainstormst hier live mit Mia/)
	assert.match(md, /Ziel/)
	assert.equal((await fetch(`${B}/b/${id}?k=falsch`)).status, 401)
	assert.equal((await fetch(`${B}/b/${id}`)).status, 401)
	const page = await fetch(`${B}/b/${id}?k=${key}`, { headers: { Accept: 'text/html,*/*' } })
	assert.match(await page.text(), /<!doctype html>/)
	const guest = page.headers.get('set-cookie').split(';')[0]
	assert.equal((await fetch(`${B}/api/b/${id}`, { headers: { cookie: guest } })).status, 200)
	assert.equal((await fetch(`${B}/api/boards`, { headers: { cookie: guest } })).status, 401)
})

test('Karten, Bereiche, Pfeile, Fehler', async () => {
	const a = await json(agent('/cards', 'POST', { kind: 'options', section: 'Login', title: 'Wie?', options: ['A', { title: 'B', pros: ['x'] }] }))
	assert.equal(a.status, 201)
	const b = await json(agent('/cards', 'POST', { id: 'idee', section: 'login', text: 'Hallo', to: [{ id: a.id, label: 'löst' }] }))
	assert.equal(b.id, 'idee')
	assert.equal((await agent('/cards', 'POST', { id: 'idee', text: 'x' })).status, 409)
	assert.match((await json(agent('/cards', 'POST', { kind: 'quatsch' }))).error, /eines von/)
	assert.match((await json(agent('/cards', 'POST', { kind: 'options', title: 'x', options: ['eins'] }))).error, /mindestens 2/)
	const before = (await json(agent(''))).cards.length
	assert.equal((await agent('/cards', 'POST', { text: 'x', to: 'gibtsnicht' })).status, 404)
	const s = await json(agent(''))
	assert.equal(s.cards.length, before, 'fehlerhafte Karte wird nicht halb angelegt')
	assert.equal(s.sections.length, 1)
	assert.equal(s.links.length, 1)
	const raw = await fetch(`${B}/api/b/${id}/cards?section=Daten&title=T%C3%B6st`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'X-Agent': 'Jörg', 'Content-Type': 'text/markdown' }, body: '**fett**' })
	assert.equal(raw.status, 201)
	assert.ok((await json(agent(''))).actors['Jörg'])
})

test('Nur der Mensch entscheidet, Agent bekommt es über wait', async () => {
	const card = (await json(agent(''))).cards.find(c => c.kind === 'options')
	assert.equal((await agent(`/cards/${card.id}/decide`, 'POST', { option: 1 })).status, 403)
	assert.equal((await agent('', 'DELETE')).status, 403)
	const { seq } = await json(agent('/wait?timeout=0'))
	const waiting = json(agent(`/wait?since=${seq}&timeout=10&only=human`))
	await new Promise(r => setTimeout(r, 100))
	await agent('/think', 'POST', { text: 'Ich denke' }, 'Codex')
	await owner(`/api/b/${id}/cards/${card.id}/decide`, 'POST', { option: 1 })
	const w = await waiting
	assert.deepEqual(w.events.map(e => [e.by, e.type, e.text]), [['Mia', 'decide', 'B']])
	assert.ok(w.seq > seq)
	assert.equal((await json(agent(`/wait?since=${w.seq}&timeout=0`))).events.length, 0)
	assert.match(await (await agent('/text')).text(), /ENTSCHIEDEN von Mia/)
})

test('Agent kann sich nicht als Mia ausgeben', async () => {
	await agent('/say', 'POST', { text: 'hi' }, 'mia')
	const e = (await json(agent(''))).events.at(-1)
	assert.equal(e.human, false)
	assert.equal(e.by, 'mia (Agent)')
})

test('Löschen und Wiederherstellen samt Pfeil', async () => {
	const r = await json(agent('/cards/idee', 'DELETE'))
	assert.equal(r.removed.length, 2)
	await owner(`/api/b/${id}/restore`, 'POST', { ids: r.removed })
	const s = await json(agent(''))
	assert.ok(s.cards.some(c => c.id === 'idee') && s.links.length === 1)
})

test('Entwurf läuft abgeschottet, Bild wird geprüft', async () => {
	const m = await json(agent('/cards', 'POST', { kind: 'mock', title: 'M', html: '<b>hi</b>' }))
	assert.match((await agent(`/cards/${m.id}/frame`)).headers.get('content-security-policy'), /^sandbox allow-scripts/)
	const up = body => fetch(`${B}/api/b/${id}/images?title=x`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'image/png' }, body })
	assert.equal((await up('abc')).status, 400, 'zählt der Inhalt, nicht der angegebene Typ')
	assert.equal((await up('<svg onload="alert(1)"></svg>')).status, 400)
	const done = await json(up(PNG))
	assert.equal(done.status, 201)
	const card = (await json(agent(''))).cards.find(c => c.id === done.id)
	assert.deepEqual([card.w, card.h], [2, 3])
	const file = await agent(`/files/${card.file}`)
	assert.equal(file.headers.get('content-type'), 'image/png')
	const plain = await json(agent('/cards', 'POST', { kind: 'image', data: PNG.toString('base64') }))
	assert.equal(plain.status, 201, 'Bild als Base64, ohne Titel')
})

test('Bilder aus dem Netz: private Adressen bleiben tabu', async () => {
	for (const url of ['http://127.0.0.1/a.png', 'http://localhost/a.png', 'http://192.168.1.1/a.png', 'http://2130706433/a.png', 'http://[::1]/a.png', 'http://169.254.169.254/a.png', 'http://example.com:8080/a.png', 'file:///etc/passwd', 'quatsch']) {
		const r = await json(agent('/cards', 'POST', { kind: 'image', url }))
		assert.equal(r.status, 400, url)
	}
	assert.ok(isPublic('1.1.1.1') && !isPublic('10.1.2.3') && !isPublic('100.64.0.1') && !isPublic('::1'))
})

test('Grafik-Arten: gespeichert, geprüft und als Text lesbar', async () => {
	const add = card => json(agent('/cards', 'POST', { section: 'Grafik', title: 'T', ...card }))
	const good = [
		{ kind: 'chart', type: 'donut', data: [{ label: 'A', value: 3 }, { label: 'B', value: 1 }] },
		{ kind: 'chart', type: 'line', unit: '€', labels: ['x', 'y'], series: [{ name: 'Reihe', values: [1, null] }] },
		{ kind: 'stats', stats: [{ value: '355 €', label: 'Einmalkosten' }] },
		{ kind: 'mindmap', root: { text: 'Wurzel', children: ['Ast', { text: 'Ast 2', children: ['Zweig'] }] } },
		{ kind: 'matrix', axes: { x: 'Aufwand', y: 'Nutzen' }, items: [{ label: 'Punkt', x: 120, y: 5 }] },
		{ kind: 'drawing', svg: '<svg viewBox="0 0 10 10"><circle r="3"/></svg>' },
		{ kind: 'steps', steps: [{ text: 'Los', when: 'Montag' }] },
	]
	const ids = []
	for (const c of good) {
		const r = await add(c)
		assert.equal(r.status, 201, `${c.kind}: ${r.error}`)
		ids.push(r.id)
	}
	const s = await json(agent(''))
	const of = i => s.cards.find(c => c.id === ids[i])
	assert.equal(of(0).chart, 'donut')
	assert.equal(of(0).type, 'card')
	assert.equal(of(4).items[0].x, 100)
	assert.equal(of(5).kind, 'svg')
	const text = await (await agent('/text')).text()
	for (const part of ['355 € Einmalkosten', 'Zweig', '| Reihe | 1 | – |', 'Punkt: 100 / 5', 'Montag: Los']) assert.ok(text.includes(part), part)
	assert.equal((await agent(`/cards/${ids[1]}`, 'PATCH', { type: 'area' })).status, 200)
	assert.equal((await json(agent(''))).cards.find(c => c.id === ids[1]).chart, 'area')
	for (const c of [
		{ kind: 'chart', type: 'torte', data: [{ label: 'A', value: 1 }] },
		{ kind: 'chart', type: 'donut', data: [{ label: 'A', value: -1 }] },
		{ kind: 'chart', labels: ['x', 'y'], series: [{ name: 'R', values: [1] }] },
		{ kind: 'svg', svg: '<div>' },
		{ kind: 'svg', svg: '<svg></svg>' },
		{ kind: 'mindmap', root: { text: 'allein' } },
		{ kind: 'stats', stats: [] },
	]) assert.equal((await add(c)).status, 400, JSON.stringify(c))
})

test('Jeder Befehl aus der Anleitung funktioniert so, wie er dasteht', async () => {
	const md = await (await fetch(`${B}/b/${id}?k=${key}`)).text()
	const bodies = [...md.matchAll(/<<'EOF'\n(\{[\s\S]*?)\nEOF/g)].map(m => JSON.parse(m[1]))
	assert.equal(bodies.length, 2)
	for (const b of bodies) assert.equal((await agent('/cards', 'POST', b)).status, 201)
	assert.ok(!md.includes('undefined'))
})

test('Neuer Schlüssel sperrt den alten aus, fremde Herkunft auch', async () => {
	assert.equal((await fetch(`${B}/api/b/${id}/say`, { method: 'POST', headers: { cookie, origin: 'https://boese.example' }, body: '{"text":"x"}' })).status, 403)
	await owner(`/api/b/${id}/key`, 'POST', {})
	assert.equal((await agent('')).status, 401)
})

test('Login-Bremse: pro Adresse und insgesamt von außen, Heimnetz bleibt frei', async () => {
	const go = (password, ip) => fetch(`${B}/api/login`, { method: 'POST', headers: ip ? { 'CF-Connecting-IP': ip } : {}, body: JSON.stringify({ password }) }).then(r => r.status)
	for (let i = 0; i < 10; i++) assert.equal(await go('falsch', '203.0.113.1'), 401)
	assert.equal(await go('geheim', '203.0.113.1'), 429)
	assert.equal(await go('geheim', '203.0.113.2'), 200)
	for (let i = 0; i < 90; i++) await go('falsch', `198.51.100.${i}`)
	assert.equal(await go('geheim', '203.0.113.3'), 429)
	assert.equal(await go('geheim'), 200)
})

test('Zustand des Agents: wartet, liest, fertig, übersteht das Warten im Hintergrund', async () => {
	const pause = ms => new Promise(r => setTimeout(r, ms))
	const b = await json(owner('/api/boards', 'POST', { title: 'Zustand' }))
	id = b.id
	key = new URL(b.link).searchParams.get('k')
	const of = async name => (await json(agent(''))).presence[name]
	const q = await json(agent('/cards', 'POST', { kind: 'question', title: 'Welches Maß?' }, 'Zoe'))
	assert.deepEqual([(await of('Zoe')).doing, (await of('Zoe')).card], ['act', q.id])
	const waiting = json(agent(`/wait?since=${q.seq}&timeout=10`, 'GET', undefined, 'Zoe'))
	await pause(100)
	assert.deepEqual([(await of('Zoe')).doing, (await of('Zoe')).listening], ['wait', 1])
	assert.equal((await json(owner('/api/boards'))).boards.find(b => b.id === id).agents.find(a => a.name === 'Zoe').asks, 1)
	await owner(`/api/b/${id}/cards/${q.id}/comments`, 'POST', { text: '60 mm' })
	await waiting
	const p = await of('Zoe')
	assert.deepEqual([p.doing, p.heard, p.listening], ['read', true, 0])
	assert.match((await json(agent(`/wait?timeout=1`, 'GET', undefined, 'Zoe'))).hint, /keine Frage offen.*\/done/)
	assert.equal((await of('Zoe')).doing, 'pause')
	assert.match((await json(agent('/say', 'POST', { text: 'Passt so.' }, 'Zoe'))).hint, /\/done/)
	const still = json(agent('/wait?timeout=1', 'GET', undefined, 'Zoe'))
	await pause(100)
	assert.equal((await json(agent('/done', 'POST', undefined, 'Zoe'))).ok, true)
	await still
	assert.equal((await of('Zoe')).doing, 'done', 'ein altes Warten macht „fertig“ nicht rückgängig')
	assert.equal((await owner(`/api/b/${id}/done`, 'POST', {})).status, 403)
})

test('stateOf: nur wer etwas tut, arbeitet', async () => {
	const { stateOf } = await import('data:text/javascript,' + encodeURIComponent((await readFile(new URL('../public/util.js', import.meta.url), 'utf8')).match(/let skew = 0[\s\S]*?\n}\n/)[0] + 'const ago = () => "früher"'))
	const at = (doing, seconds, more) => stateOf({ doing, last: Date.now() - seconds * 1000, listening: 0, ...more }, more?.asks).text
	assert.equal(at('think', 100), 'arbeitet')
	assert.equal(at('say', 30), 'macht gerade nichts')
	assert.equal(at('act', 300), 'still seit 5 Min')
	assert.equal(at('done', 1), 'ist fertig')
	assert.equal(at('wait', 30, { listening: 1 }), 'hört zu')
	assert.equal(at('wait', 30, { listening: 1, asks: 1 }), 'wartet auf deine Antwort')
	assert.equal(at('pause', 10, { asks: 3 }), 'wartet auf 3 Antworten')
	assert.equal(at('pause', 100, { asks: 3 }), 'still seit 2 Min')
	assert.equal(at('act', 5, { listening: 1, asks: 1 }), 'arbeitet')
	assert.equal(at('read', 5, { heard: true }), 'liest deine Antwort')
})

test('Brett kopieren, suchen, Schritte abhaken', async () => {
	const pause = ms => new Promise(r => setTimeout(r, ms))
	const list = await json(agent('/cards', 'POST', { kind: 'steps', title: 'Einkauf', steps: ['Schrauben', 'Überwurfmutter'] }))
	const pic = await json(fetch(`${B}/api/b/${id}/images?title=Foto`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'X-Agent': 'Claude' }, body: PNG }))
	const { seq } = await json(agent('/wait?timeout=0'))
	const waiting = json(agent(`/wait?since=${seq}&timeout=5`))
	await pause(100)
	await owner(`/api/b/${id}/cards/${list.id}`, 'PATCH', { steps: [{ text: 'Schrauben', status: 'done' }, 'Überwurfmutter'] })
	assert.deepEqual((await waiting).events.map(e => [e.type, e.text]), [['check', 'erledigt: Schrauben']])

	const find = async (q, headers = { cookie }) => (await json(fetch(`${B}/api/search?q=${encodeURIComponent(q)}`, { headers }))).hits
	assert.deepEqual((await find('überwurf')).map(h => [h.card, h.title, h.line]), [[list.id, 'Einkauf', 'Überwurfmutter']])
	assert.equal((await find('einkauf gibtsnicht')).length, 0)
	assert.equal(await find('einkauf', { Authorization: `Bearer ${key}` }), undefined, 'Brett-Schlüssel durchsucht nicht alle Bretter')

	const copy = await json(owner(`/api/boards/${id}/copy`, 'POST'))
	assert.equal(copy.status, 201)
	const a = await json(owner(`/api/b/${id}`)), b = await json(owner(`/api/b/${copy.id}`))
	assert.deepEqual(b.cards, a.cards)
	assert.equal(b.board.title, 'Zustand (Kopie)')
	assert.deepEqual([b.events.length, Object.keys(b.presence).length], [0, 0])
	assert.notEqual(new URL(copy.link).searchParams.get('k'), key)
	const file = a.cards.find(c => c.id === pic.id).file
	assert.equal((await owner(`/api/b/${copy.id}/files/${file}`)).status, 200)
	assert.equal((await agent('/cards', 'POST', { text: 'neu' })).status, 201)
	assert.equal((await json(owner(`/api/b/${copy.id}`))).cards.length, a.cards.length, 'Kopie und Original sind getrennt')
})

test('Stimme: spricht die Karte, merkt sich den Ton, nur mit Zugang', async () => {
	await agent('/cards', 'POST', { id: 'ton', kind: 'stats', title: 'Ergebnis', stats: [{ value: '650 kWh', label: 'im Jahr' }] })
	const r = await json(agent('/voice?card=ton&voice=M1'))
	assert.equal(r.text, 'Ergebnis. 650 kWh im Jahr.')
	assert.equal(r.seconds, 2.5)
	assert.equal(Buffer.from(r.audio, 'base64').toString(), 'ton')
	assert.deepEqual(heard.at(-1), { text: 'Ergebnis. sechshundertfünfzig Kilowattstunden im Jahr.', voice: 'M1', speed: 1 })
	const n = heard.length
	await agent('/voice?card=ton&voice=M1')
	assert.equal(heard.length, n, 'Beim zweiten Mal aus dem Vorrat')
	await agent('/cards/ton', 'PATCH', { speak: 'So viel kommt raus.' })
	assert.equal((await json(agent('/voice?card=ton&voice=M1'))).text, 'So viel kommt raus.')
	assert.equal((await agent('/voice?card=ton&voice=X')).status, 404)
	assert.equal((await fetch(`${B}/api/b/${id}/voice?card=ton`)).status, 401)
})

test('Stimme: Zahlen und Zeichen werden Wörter', () => {
	for (const [a, b] of [
		['14,90 € statt 1.240 €', 'vierzehn Euro neunzig statt tausendzweihundertvierzig Euro'],
		['3–5 Tage, ca. 40 % mehr', 'drei bis fünf Tage, circa vierzig Prozent mehr'],
		['2,9 Jahre, 1 Modul, 21 V', 'zwei Komma neun Jahre, ein Modul, einundzwanzig Volt'],
		['Am 15.12.2026 um 14:32', 'Am fünfzehnten Dezember zweitausendsechsundzwanzig um vierzehn Uhr zweiunddreißig'],
		['Strom → Netz & Akku', 'Strom, dann Netz und Akku'],
	]) assert.equal(spoken(a), b)
	assert.equal(narrate({ kind: 'options', title: 'Was nun?', options: [{ title: 'A', pros: [] }, { title: 'B', pros: ['Billig'], recommended: true }] }), 'Was nun? Zur Wahl stehen: A und B. Mein Tipp ist: B. Billig.')
	assert.equal(narrate({ kind: 'text', title: 'Plan', text: '- **Erstens** das\n- dann [das](https://x.de)\n\n| a | b |\n|---|---|' }), 'Plan. Erstens das. Dann das.')
})
