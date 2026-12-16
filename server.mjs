// Bierdeckel: Whiteboards, auf denen Mensch und AI-Agents live zusammen denken.
// Node ohne Abhängigkeiten. Daten in DATA_DIR (bierdeckel.db, files/, session.key).
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { fetchImage, measure, sniff, IMAGE_TYPES } from './images.mjs'
import { VOICES, narrate, intro, speak } from './voice.mjs'
import { agentGuide, workspaceGuide, boardAsText } from './guide.mjs'

const PORT = Number(process.env.PORT || 8000)
const DATA = process.env.DATA_DIR || './data'
const PASSWORD = process.env.APP_PASSWORD
const OWNER = process.env.OWNER_NAME || 'Chef'
const BASE = (process.env.BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '')
const PUBLIC = path.join(import.meta.dirname, 'public')
const COLORS = 6
const LANES = 3
const KINDS = ['note', 'text', 'question', 'options', 'diagram', 'chart', 'steps', 'mock', 'image', 'svg', 'mindmap', 'matrix', 'stats']
const ALIAS = { html: 'mock', drawing: 'svg', img: 'image', kpi: 'stats', list: 'steps' }
const WIDE = new Set(['options', 'diagram', 'chart', 'mock', 'image', 'svg', 'mindmap', 'matrix', 'stats'])

if (!PASSWORD) {
	console.error('APP_PASSWORD fehlt')
	process.exit(1)
}

fs.mkdirSync(path.join(DATA, 'files'), { recursive: true })
const keyFile = path.join(DATA, 'session.key')
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
const SESSION_KEY = fs.readFileSync(keyFile, 'utf8').trim()

const db = new DatabaseSync(path.join(DATA, 'bierdeckel.db'))
db.exec(`
	PRAGMA journal_mode = WAL;
	PRAGMA foreign_keys = ON;
	CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS boards (
		id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', key TEXT NOT NULL,
		actors TEXT NOT NULL DEFAULT '{}', counter INTEGER NOT NULL DEFAULT 0,
		created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS items (
		board TEXT NOT NULL REFERENCES boards(id), id TEXT NOT NULL, type TEXT NOT NULL,
		data TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (board, id)
	);
	CREATE TABLE IF NOT EXISTS events (
		seq INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL REFERENCES boards(id),
		ts INTEGER NOT NULL, data TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS events_board ON events (board, seq);
`)

const q = {
	setting: db.prepare('SELECT value FROM settings WHERE name = ?'),
	saveSetting: db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value'),
	boards: db.prepare('SELECT * FROM boards WHERE deleted = 0 ORDER BY updated DESC'),
	board: db.prepare('SELECT * FROM boards WHERE id = ?'),
	addBoard: db.prepare('INSERT INTO boards (id, title, goal, key, created, updated) VALUES (?, ?, ?, ?, ?, ?)'),
	saveBoard: db.prepare('UPDATE boards SET title = ?, goal = ?, key = ?, actors = ?, counter = ?, updated = ?, deleted = ? WHERE id = ?'),
	items: db.prepare('SELECT * FROM items WHERE board = ? AND deleted = 0 ORDER BY rowid'),
	item: db.prepare('SELECT * FROM items WHERE board = ? AND id = ?'),
	addItem: db.prepare('INSERT INTO items (board, id, type, data) VALUES (?, ?, ?, ?)'),
	saveItem: db.prepare('UPDATE items SET data = ?, deleted = ? WHERE board = ? AND id = ?'),
	addEvent: db.prepare('INSERT INTO events (board, ts, data) VALUES (?, ?, ?)'),
	eventsSince: db.prepare('SELECT * FROM events WHERE board = ? AND seq > ? ORDER BY seq LIMIT 300'),
	lastEvents: db.prepare('SELECT * FROM (SELECT * FROM events WHERE board = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq'),
	maxSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE board = ?'),
}

const newKey = () => randomBytes(18).toString('base64url')
if (!q.setting.get('workspaceKey')) q.saveSetting.run('workspaceKey', newKey())
const workspaceKey = () => q.setting.get('workspaceKey').value

// ---------------------------------------------------------------- Hilfen

class Fail extends Error {
	constructor(status, message) {
		super(message)
		this.status = status
	}
}
const bad = message => new Fail(400, message)
const sha = s => createHash('sha256').update(String(s)).digest()
const same = (a, b) => timingSafeEqual(sha(a), sha(b))
const sessionToken = createHmac('sha256', SESSION_KEY).update(`owner:${PASSWORD}`).digest('base64url')
const boardCookie = board => createHmac('sha256', SESSION_KEY).update(`board:${board.id}:${board.key}`).digest('base64url')

function str(value, name, max, required = false) {
	if (value === undefined || value === null) value = ''
	if (typeof value === 'number') value = String(value)
	if (typeof value !== 'string') throw bad(`"${name}" muss ein Text sein`)
	value = value.trim()
	if (required && !value) throw bad(`"${name}" fehlt`)
	if (value.length > max) throw bad(`"${name}" ist zu lang (höchstens ${max} Zeichen)`)
	return value
}

function list(value, name, max) {
	if (value === undefined || value === null) return []
	if (!Array.isArray(value)) throw bad(`"${name}" muss eine Liste sein`)
	if (value.length > max) throw bad(`"${name}" hat zu viele Einträge (höchstens ${max})`)
	return value
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const num = (value, name) => {
	if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`"${name}" muss eine Zahl sein`)
	return Math.round(value * 1000) / 1000
}

function cookies(req) {
	const out = {}
	for (const part of (req.headers.cookie || '').split(';')) {
		const i = part.indexOf('=')
		if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
	}
	return out
}

function cookie(name, value, age = 400 * 86400) {
	return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${BASE.startsWith('https') ? '; Secure' : ''}`
}

function body(req, limit) {
	return new Promise((resolve, reject) => {
		const chunks = []
		let size = 0
		req.on('data', c => {
			size += c.length
			if (size > limit) {
				reject(new Fail(413, `Zu groß (höchstens ${Math.round(limit / 1024)} KB)`))
				req.resume()
				req.removeAllListeners('data')
			} else chunks.push(c)
		})
		req.on('end', () => resolve(Buffer.concat(chunks)))
		req.on('error', reject)
	})
}

async function jsonBody(req) {
	const raw = (await body(req, 1024 * 1024)).toString('utf8')
	if (!raw.trim()) return {}
	try {
		return JSON.parse(raw) ?? {}
	} catch (e) {
		throw bad(`Das ist kein gültiges JSON: ${e.message}. Zeilenumbrüche in Texten als \\n schreiben.`)
	}
}

function send(res, status, data, headers = {}) {
	const text = typeof data === 'string'
	res.writeHead(status, {
		'Content-Type': text ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		...headers,
	})
	res.end(text ? data : JSON.stringify(data))
}

// ---------------------------------------------------------------- Live-Zustand (nur im Speicher)

const streams = new Map() // Brett-ID oder '*' → Set<res>
const waiters = new Map() // Brett-ID → Set<{name, onlyHuman, done}>
const presence = new Map() // Brett-ID → Map<name, {doing, listening, last, thought, thoughtAt, card}>

const bucket = (map, id, make) => map.get(id) || (map.set(id, make()), map.get(id))

function push(channel, data) {
	for (const res of streams.get(channel) || []) res.write(`data: ${JSON.stringify(data)}\n\n`)
}

// "doing" ist das Letzte, was der Agent nachweislich getan hat. Was daraus folgt
// (arbeitet, wartet, still), entscheidet stateOf() im Browser mit der Uhr.
// think, act, say, read (hat Neues abgeholt), wait, pause (Warten lief ab), done (hat sich abgemeldet)
const DOING = { think: 'think', say: 'say', done: 'done' }

function present(board, name, change) {
	const all = liveOf(board)
	const old = all.get(name)
	const now = { doing: '', listening: 0, thought: '', thoughtAt: 0, card: null, ...old, last: Date.now(), ...change }
	all.set(name, now)
	push(board.id, { type: 'presence', name, ...now })
	if (old?.doing !== now.doing || old?.listening !== now.listening) push('*', { type: 'boards' })
}

// Nach einem Neustart kommt der letzte Stand jedes Agents aus dem Verlauf, sonst wäre sein Stift weg.
function liveOf(board) {
	let all = presence.get(board.id)
	if (all) return all
	presence.set(board.id, all = new Map())
	for (const e of q.lastEvents.all(board.id, 400).map(parseEvent)) {
		if (e.human) continue
		const old = all.get(e.by)
		all.set(e.by, { listening: 0, thought: '', thoughtAt: 0, card: null, ...old, doing: DOING[e.type] || 'act', last: e.ts, ...pointsAt(e) })
	}
	return all
}
const pointsAt = e => e.card && ['think', 'card', 'edit', 'comment', 'vote'].includes(e.type) ? { card: e.card } : {}

// ---------------------------------------------------------------- Bretter

const parseItem = row => ({ ...JSON.parse(row.data), id: row.id, type: row.type })
const parseEvent = row => ({ ...JSON.parse(row.data), seq: row.seq, ts: row.ts })

function loadBoard(id) {
	const row = q.board.get(id)
	if (!row || row.deleted) throw new Fail(404, 'Dieses Brett gibt es nicht (mehr)')
	row.actors = JSON.parse(row.actors)
	return row
}

function saveBoard(b) {
	b.updated = Date.now()
	q.saveBoard.run(b.title, b.goal, b.key, JSON.stringify(b.actors), b.counter, b.updated, b.deleted, b.id)
}

function createBoard(input) {
	const title = str(input.title, 'title', 120, true)
	const goal = str(input.goal, 'goal', 4000)
	const id = randomBytes(5).toString('hex')
	const now = Date.now()
	q.addBoard.run(id, title, goal, newKey(), now, now)
	push('*', { type: 'boards' })
	return loadBoard(id)
}

// Kopie mit allen Karten, Pfeilen und Bildern, aber ohne Verlauf und mit eigenem Schlüssel.
function copyBoard(src) {
	const b = createBoard({ title: `${src.title.slice(0, 110)} (Kopie)`, goal: src.goal })
	Object.assign(b, { actors: src.actors, counter: src.counter })
	for (const row of q.items.all(src.id)) q.addItem.run(b.id, row.id, row.type, row.data)
	const from = path.join(DATA, 'files', src.id)
	if (fs.existsSync(from)) fs.cpSync(from, path.join(DATA, 'files', b.id), { recursive: true })
	saveBoard(b)
	push('*', { type: 'boards' })
	return b
}

// Sucht in allen Brettern. Jedes Wort muss vorkommen, Treffer im Titel stehen vorn.
function search(text) {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean)
	if (!words.length) return []
	const hits = []
	for (const b of q.boards.all()) {
		const all = t => words.every(w => t.toLowerCase().includes(w))
		if (all(b.title)) hits.push({ board: b.id, title: b.title, rank: 0 })
		for (const c of cardsOf(b)) {
			const title = labelOf(c)
			const rest = [c.text, ...(c.options || []).flatMap(o => [o.title, o.text]), ...(c.steps || []).map(x => x.text), ...c.comments.map(k => k.text)].filter(Boolean).join('\n')
			if (!all(`${title}\n${rest}`)) continue
			const line = rest.split('\n').find(l => words.some(w => l.toLowerCase().includes(w))) || ''
			hits.push({ board: b.id, boardTitle: b.title, card: c.id, kind: c.kind, by: c.by, title, line: line.slice(0, 160), rank: all(title) ? 1 : 2 })
		}
	}
	return hits.sort((a, b) => a.rank - b.rank).slice(0, 40)
}

const linkOf = b => `${BASE}/b/${b.id}?k=${b.key}`

function actorOf(board, who) {
	let a = board.actors[who.name]
	if (!a) {
		const used = Object.values(board.actors).filter(x => !x.human).length
		a = board.actors[who.name] = { color: who.human ? -1 : used % COLORS, human: who.human }
		saveBoard(board)
		push(board.id, { type: 'actors', actors: board.actors })
	}
	return a
}

function snapshot(board, who) {
	const items = q.items.all(board.id).map(parseItem)
	const live = Object.fromEntries(liveOf(board))
	return {
		board: { id: board.id, title: board.title, goal: board.goal, created: board.created, updated: board.updated },
		link: linkOf(board),
		me: who.name,
		owner: who.owner,
		voices: VOICES,
		actors: board.actors,
		presence: live,
		sections: items.filter(i => i.type === 'section'),
		cards: items.filter(i => i.type === 'card'),
		links: items.filter(i => i.type === 'link'),
		events: q.lastEvents.all(board.id, 200).map(parseEvent),
		seq: q.maxSeq.get(board.id).seq,
	}
}

const isOpen = c => (c.kind === 'options' && c.decided == null) || (c.kind === 'question' && !c.answered)
const openOf = (cards, name) => cards.filter(c => c.by === name && isOpen(c))

function summary(board) {
	const items = q.items.all(board.id).map(parseItem)
	const cards = items.filter(i => i.type === 'card')
	const actors = typeof board.actors === 'string' ? JSON.parse(board.actors) : board.actors
	const live = liveOf(board)
	return {
		id: board.id,
		title: board.title,
		goal: board.goal,
		updated: board.updated,
		cards: cards.length,
		open: cards.filter(isOpen).length,
		agents: Object.entries(actors).filter(([, a]) => !a.human).map(([name, a]) => ({ name, color: a.color, ...live.get(name), asks: openOf(cards, name).length })),
		map: items.filter(i => i.type === 'section').sort((a, b) => a.order - b.order).map(s => ({
			lane: s.lane,
			cards: cards.filter(c => c.section === s.id).sort((a, b) => a.order - b.order).slice(0, 8).map(c => ({ color: actors[c.by]?.color ?? -1, wide: !!c.wide, kind: c.kind, ...(c.file ? { file: c.file } : {}) })),
		})),
	}
}

// Ereignis: landet im Verlauf, geht an alle Browser und weckt wartende Agents.
function record(board, who, event, changed = [], removed = []) {
	const ts = Date.now()
	const data = { by: who.name, human: !!who.human, ...event }
	const seq = Number(q.addEvent.run(board.id, ts, JSON.stringify(data)).lastInsertRowid)
	const full = { ...data, seq, ts }
	saveBoard(board)
	push(board.id, { type: 'change', event: full, items: changed, removed })
	push('*', { type: 'boards' })
	if (!who.human) present(board, who.name, { doing: DOING[event.type] || 'act', ...pointsAt(event), ...(event.type === 'think' ? { thought: event.text, thoughtAt: ts } : event.type === 'done' ? { thought: '' } : {}) })
	for (const w of [...(waiters.get(board.id) || [])]) {
		if (w.name !== who.name && (!w.onlyHuman || who.human)) w.done([full])
	}
	return full
}

// Stille Änderung (Verschieben): sehen alle Browser, weckt aber keinen Agent.
function silent(board, changed, removed = []) {
	saveBoard(board)
	push(board.id, { type: 'change', items: changed, removed })
	push('*', { type: 'boards' })
}

function getItem(board, id, type, label) {
	const row = q.item.get(board.id, id)
	if (!row || row.deleted || row.type !== type) throw new Fail(404, `${label} "${id}" gibt es auf diesem Brett nicht`)
	return parseItem(row)
}

function storeItem(board, item) {
	const { id, type, ...data } = item
	data.rev = (data.rev || 0) + 1
	item.rev = data.rev
	q.saveItem.run(JSON.stringify(data), 0, board.id, id)
	return item
}

function checkId(board, id) {
	if (id === undefined || id === null) return
	if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw bad('"id" darf nur a-z, 0-9 und - enthalten (höchstens 40 Zeichen)')
	if (q.item.get(board.id, id)) throw new Fail(409, `Die ID "${id}" ist schon vergeben. Ändern geht mit PATCH.`)
}

function insertItem(board, type, wishId, data) {
	checkId(board, wishId)
	let id = wishId
	if (id === undefined || id === null) {
		do id = `${{ card: 'k', section: 'b', link: 'p' }[type]}${++board.counter}`
		while (q.item.get(board.id, id))
	}
	data.rev = 1
	q.addItem.run(board.id, id, type, JSON.stringify(data))
	return { ...data, id, type }
}

const sectionsOf = board => q.items.all(board.id).filter(r => r.type === 'section').map(parseItem)
const cardsOf = board => q.items.all(board.id).filter(r => r.type === 'card').map(parseItem)

function addSection(board, who, input) {
	const title = str(input.title, 'title', 120, true)
	const all = sectionsOf(board)
	const order = all.reduce((m, s) => Math.max(m, s.order), 0) + 1
	const data = { title, text: str(input.text, 'text', 1000), by: who.name, ts: Date.now(), order, lane: all.length % LANES, x: null, y: null }
	if (input.x !== undefined && input.x !== null) Object.assign(data, { x: num(input.x, 'x'), y: num(input.y, 'y') })
	return insertItem(board, 'section', input.id, data)
}

// Bereich per ID oder per Name; unbekannte Namen legen einen neuen Bereich an.
function findSection(board, who, wanted, created) {
	const name = str(wanted, 'section', 120) || 'Ideen'
	const all = sectionsOf(board)
	const hit = all.find(s => s.id === name) || all.find(s => s.title.toLowerCase() === name.toLowerCase())
	if (hit) return hit
	const fresh = addSection(board, who, { title: name })
	created.push(fresh)
	return fresh
}

const STATUS = ['open', 'doing', 'done']
const CHARTS = ['bar', 'column', 'line', 'area', 'donut']

// Prüft die Felder, die zur Art der Karte gehören. Bei PATCH nur die mitgeschickten.
function cardFields(kind, input, patch) {
	const out = {}
	const take = (name, fn) => {
		if (!patch || has(input, name)) out[name] = fn()
	}
	take('title', () => str(input.title, 'title', 200, !patch && !['note', 'text', 'image'].includes(kind)))
	take('text', () => str(input.text, 'text', 20000, kind === 'note'))
	if (has(input, 'speak')) out.speak = str(input.speak, 'speak', 700)
	if (!patch && kind === 'text' && !out.title && !out.text) throw bad('Die Karte braucht "title" oder "text"')
	if (kind === 'options') {
		take('options', () => {
			const raw = list(input.options, 'options', 8)
			if (raw.length < 2) throw bad('"options" braucht mindestens 2 Einträge, z. B. [{"title":"…","pros":["…"],"cons":["…"]}]')
			return raw.map(o => {
				if (typeof o === 'string') o = { title: o }
				if (!o || typeof o !== 'object') throw bad('Jede Option ist ein Text oder ein Objekt mit "title"')
				return {
					title: str(o.title, 'options.title', 160, true),
					text: str(o.text, 'options.text', 2000),
					pros: list(o.pros, 'pros', 8).map(p => str(p, 'pros', 300)),
					cons: list(o.cons, 'cons', 8).map(p => str(p, 'cons', 300)),
					recommended: o.recommended === true,
				}
			})
		})
	}
	if (kind === 'diagram') take('mermaid', () => str(input.mermaid, 'mermaid', 20000, true))
	if (kind === 'mock') {
		take('html', () => str(input.html, 'html', 400000, true))
		take('height', () => Math.min(900, Math.max(120, input.height === undefined ? 360 : num(input.height, 'height'))))
	}
	if (kind === 'chart') {
		take('unit', () => str(input.unit, 'unit', 20))
		// Heißt gespeichert „chart“, denn „type“ unterscheidet Karte, Bereich und Pfeil.
		if (!patch || has(input, 'type')) {
			out.chart = input.type || 'bar'
			if (!CHARTS.includes(out.chart)) throw bad(`"type" ist eines von: ${CHARTS.join(', ')}`)
		}
		const many = has(input, 'series')
		if (many) {
			out.labels = list(input.labels, 'labels', 60).map(l => str(l, 'labels', 80, true))
			out.series = list(input.series, 'series', 6).map(x => {
				const values = list(x?.values, 'series.values', 60).map(v => v === null ? null : num(v, 'series.values'))
				if (values.length !== out.labels.length) throw bad('Jede Reihe in "series" braucht genau so viele "values", wie es "labels" gibt')
				return { name: str(x?.name, 'series.name', 60, true), values }
			})
			if (!out.series.length || !out.labels.length) throw bad('"labels" und "series" dürfen nicht leer sein')
			out.data = null
		} else take('data', () => {
			const raw = list(input.data, 'data', 60)
			if (!raw.length) throw bad('"data" braucht Einträge, z. B. [{"label":"Heute","value":12}]. Für mehrere Reihen "labels" und "series".')
			return raw.map(d => ({ label: str(d?.label, 'data.label', 80, true), value: num(d?.value, 'data.value') }))
		})
		if (has(input, 'data') && !many) out.series = out.labels = null
		if (!patch && out.chart === 'donut' && (many || out.data.length > 8 || out.data.some(d => d.value < 0))) throw bad('"donut" braucht "data" mit höchstens 8 positiven Werten')
	}
	if (kind === 'svg') take('svg', () => {
		const svg = str(input.svg, 'svg', 300000, true)
		if (!/<svg[\s>]/i.test(svg)) throw bad('"svg" muss ein <svg>-Element enthalten')
		if (!/viewBox=/i.test(svg)) throw bad('Das <svg> braucht eine viewBox, z. B. viewBox="0 0 800 450"')
		return svg
	})
	if (kind === 'stats') take('stats', () => {
		const raw = list(input.stats, 'stats', 8)
		if (!raw.length) throw bad('"stats" braucht Einträge, z. B. [{"value":"355 €","label":"Einmalkosten"}]')
		return raw.map(x => ({ value: str(x?.value, 'stats.value', 24, true), label: str(x?.label, 'stats.label', 80, true), note: str(x?.note, 'stats.note', 120) }))
	})
	if (kind === 'matrix') {
		take('axes', () => ({ x: str(input.axes?.x, 'axes.x', 40, true), y: str(input.axes?.y, 'axes.y', 40, true) }))
		take('items', () => {
			const raw = list(input.items, 'items', 24)
			if (!raw.length) throw bad('"items" braucht Einträge, z. B. [{"label":"Passkey","x":80,"y":90}]')
			const pct = (v, n) => Math.min(100, Math.max(0, num(v, n)))
			return raw.map(i => ({ label: str(i?.label, 'items.label', 60, true), x: pct(i?.x, 'items.x'), y: pct(i?.y, 'items.y'), highlight: i.highlight === true }))
		})
	}
	if (kind === 'mindmap') take('root', () => {
		let n = 0
		const walk = (x, depth) => {
			if (typeof x === 'string') x = { text: x }
			if (++n > 80) throw bad('Die Mindmap hat zu viele Äste (höchstens 80)')
			if (depth > 5) throw bad('Die Mindmap ist zu tief (höchstens 5 Ebenen)')
			return { text: str(x?.text, 'root.text', 120, true), children: list(x?.children, 'children', 20).map(c => walk(c, depth + 1)) }
		}
		const root = walk(input.root, 1)
		if (!root.children.length) throw bad('"root" braucht "children", z. B. {"text":"Thema","children":["Ast",{"text":"Ast","children":["Zweig"]}]}')
		return root
	})
	if (kind === 'steps') {
		take('steps', () => {
			const raw = list(input.steps, 'steps', 40)
			if (!raw.length) throw bad('"steps" braucht Einträge, z. B. ["Erst das", {"text":"Dann das","status":"doing"}]')
			return raw.map(s => {
				if (typeof s === 'string') s = { text: s }
				const status = s?.status || 'open'
				if (!STATUS.includes(status)) throw bad(`"status" ist eines von: ${STATUS.join(', ')}`)
				return { text: str(s?.text, 'steps.text', 400, true), status, ...(s.when ? { when: str(s.when, 'steps.when', 40) } : {}) }
			})
		})
	}
	if (has(input, 'wide')) out.wide = !!input.wide
	else if (!patch) out.wide = WIDE.has(kind) || (kind === 'text' && out.text.length > 500)
	return out
}

const labelOf = c => c.title || (c.text || '').replace(/[#*_`>\[\]]/g, '').split('\n')[0].slice(0, 80) || (c.kind === 'image' ? 'Bild' : 'Karte')

function addCard(board, who, input, extra = {}) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Eine Karte ist ein JSON-Objekt')
	const kind = ALIAS[input.kind] || input.kind || 'text'
	if (!KINDS.includes(kind)) throw bad(`"kind" ist eines von: ${KINDS.join(', ')}`)
	checkId(board, input.id)
	const fields = cardFields(kind, input, false)
	const targets = list(typeof input.to === 'string' ? [input.to] : input.to, 'to', 20).map(t => typeof t === 'string' ? { id: t } : t)
	for (const t of targets) getItem(board, str(t?.id, 'to.id', 40, true), 'card', 'Karte')
	const created = []
	const free = who.browser && typeof input.x === 'number'
	const section = free ? null : findSection(board, who, input.section, created)
	const order = cardsOf(board).filter(c => c.section === (section?.id ?? null)).reduce((m, c) => Math.max(m, c.order), 0) + 1
	const card = insertItem(board, 'card', input.id, {
		kind, ...fields, ...extra, section: section?.id ?? null, order,
		x: free ? num(input.x, 'x') : null, y: free ? num(input.y, 'y') : null,
		by: who.name, ts: Date.now(), comments: [], votes: {},
	})
	created.push(card)
	for (const t of targets) created.push(insertItem(board, 'link', null, { from: card.id, to: t.id, label: str(t.label, 'to.label', 80), by: who.name }))
	record(board, who, { type: 'card', card: card.id, kind, title: labelOf(card), section: section?.title || '', text: kind === 'note' ? card.text : '' }, created)
	return card
}

function patchCard(board, who, id, input) {
	const card = getItem(board, id, 'card', 'Karte')
	const before = card.steps
	const changed = []
	let content = false
	const fields = cardFields(card.kind, input, true)
	if (has(input, 'append')) fields.text = str((card.text || '') + input.append, 'text', 20000)
	for (const [k, v] of Object.entries(fields)) {
		if (JSON.stringify(card[k]) !== JSON.stringify(v)) {
			card[k] = v
			content = true
			if (k === 'options') card.decided = null
		}
	}
	let moved = false
	if (has(input, 'section')) {
		if (input.section === null) Object.assign(card, { section: null, x: num(input.x, 'x'), y: num(input.y, 'y') })
		else Object.assign(card, { section: findSection(board, who, input.section, changed).id, x: null, y: null })
		moved = true
	}
	if (has(input, 'order')) {
		card.order = num(input.order, 'order')
		moved = true
	}
	if (!content && !moved) return card
	if (content) card.edited = { by: who.name, ts: Date.now() }
	storeItem(board, card)
	changed.push(card)
	// Häkchen sind für den Agent eine eigene Nachricht: Er soll nicht raten, was sich geändert hat.
	const ticked = content && who.human && card.kind === 'steps' ? before?.map((x, i) => [x, card.steps[i]]).filter(([x, y]) => y && x.text === y.text && x.status !== y.status) : []
	if (ticked?.length) record(board, who, { type: 'check', card: id, title: labelOf(card), text: ticked.map(([, y]) => `${{ open: 'offen', doing: 'läuft', done: 'erledigt' }[y.status]}: ${y.text}`).join('\n') }, changed)
	else if (content) record(board, who, { type: 'edit', card: id, title: labelOf(card) }, changed)
	else {
		silent(board, changed)
		if (!who.human) present(board, who.name, { doing: 'act', card: id })
	}
	return card
}

function removeItem(board, who, id, type, label) {
	const item = getItem(board, id, type, label)
	const gone = [id]
	if (type === 'section') for (const c of cardsOf(board)) if (c.section === id) gone.push(c.id)
	for (const row of q.items.all(board.id)) {
		const i = parseItem(row)
		if (i.type === 'link' && (gone.includes(i.from) || gone.includes(i.to)) && !gone.includes(i.id)) gone.push(i.id)
	}
	for (const g of gone) {
		const { id: _i, type: _t, ...data } = parseItem(q.item.get(board.id, g))
		q.saveItem.run(JSON.stringify(data), 1, board.id, g)
	}
	if (type === 'link') silent(board, [], gone)
	else record(board, who, { type: 'delete', card: id, title: type === 'section' ? item.title : labelOf(item), what: type }, [], gone)
	return { removed: gone }
}

// ---------------------------------------------------------------- Zugang

const TRY_WINDOW = 10 * 60000
const tries = new Map()
let publicTries = []
function login(req, res, input) {
	// Cloudflare setzt CF-Connecting-IP. Aus dem Heimnetz fehlt der Header.
	const outside = req.headers['cf-connecting-ip']
	const ip = String(outside || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim()
	const now = Date.now()
	for (const [k, v] of tries) if (now - v.at(-1) > TRY_WINDOW) tries.delete(k)
	publicTries = publicTries.filter(t => now - t < 3600000)
	const recent = (tries.get(ip) || []).filter(t => now - t < TRY_WINDOW)
	if (recent.length >= 10) throw new Fail(429, 'Zu viele Versuche. Warte zehn Minuten.')
	// Gegen Raten von vielen Adressen aus. Das Heimnetz bleibt davon unberührt.
	if (outside && publicTries.length >= 100) throw new Fail(429, 'Gerade gibt es zu viele falsche Anmeldungen aus dem Internet. Versuch es in einer Stunde oder aus dem Heimnetz.')
	if (!same(input.password || '', PASSWORD)) {
		tries.set(ip, [...recent, now])
		if (outside) publicTries.push(now)
		throw new Fail(401, 'Das Passwort stimmt nicht')
	}
	tries.delete(ip)
	send(res, 200, { ok: true }, { 'Set-Cookie': cookie('db_session', sessionToken) })
}

function keyFrom(req, url) {
	const auth = req.headers.authorization || ''
	return auth.startsWith('Bearer ') ? auth.slice(7).trim() : url.searchParams.get('k') || ''
}

function agentName(req, url) {
	let name = url.searchParams.get('as') || req.headers['x-agent'] || ''
	if (!url.searchParams.get('as')) {
		// curl schickt Umlaute als UTF-8, fetch als Latin-1.
		const utf8 = Buffer.from(String(name), 'latin1').toString('utf8')
		if (!utf8.includes('\ufffd')) name = utf8
	}
	name = name.replace(/[\x00-\x1f<>]/g, '').trim().slice(0, 30) || 'Agent'
	// Niemand mit Agent-Link darf sich als der Mensch ausgeben.
	return name.toLowerCase() === OWNER.toLowerCase() ? `${name} (Agent)` : name
}

const isOwner = req => {
	const c = cookies(req).db_session
	return !!c && same(c, sessionToken)
}

function accessBoard(req, url, board) {
	const key = keyFrom(req, url)
	if (key) {
		if (!same(key, board.key) && !same(key, workspaceKey())) throw new Fail(401, 'Der Schlüssel im Link stimmt nicht (mehr). Bitte um einen neuen Link.')
		return { name: agentName(req, url), human: false, owner: false, browser: false }
	}
	if (isOwner(req)) return { name: OWNER, human: true, owner: true, browser: true }
	const c = cookies(req)[`db_${board.id}`]
	if (c && same(c, boardCookie(board))) return { name: 'Gast', human: true, owner: false, browser: true }
	throw new Fail(401, 'Nicht angemeldet. Agents brauchen den Link mit ?k=…')
}

const ownerOnly = who => {
	if (!who.owner) throw new Fail(403, `Das darf nur ${OWNER}. Schlag es auf dem Brett vor und warte auf die Antwort.`)
}

// ---------------------------------------------------------------- Auslieferung

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src blob: data:; font-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
const MOCK_CSP = `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${BASE}/vendor/; style-src 'unsafe-inline'; img-src data: blob:; font-src data: ${BASE}/fonts/; frame-ancestors 'self'`

// Entwürfe bekommen Schrift, Farben und Grundstile des Bretts. Ganze HTML-Seiten bleiben, wie sie sind.
const KIT = fs.readFileSync(path.join(PUBLIC, 'kit.css'), 'utf8').replaceAll('/fonts/', `${BASE}/fonts/`)
function frameHtml(html, dark) {
	const map = `<script type="importmap">${JSON.stringify({ imports: { three: `${BASE}/vendor/three.module.min.js`, 'three/addons/controls/OrbitControls.js': `${BASE}/vendor/OrbitControls.js` } })}</script>`
	if (/<html|<!doctype/i.test(html)) return html.replace(/<head[^>]*>|<html[^>]*>|<!doctype[^>]*>/i, m => `${m}${map}`)
	return `<!doctype html><html lang="de" data-theme="${dark ? 'dark' : 'light'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${map}<style>${KIT}</style><body>${html}`
}

const files = new Map()
for (const f of fs.readdirSync(PUBLIC, { recursive: true, withFileTypes: true })) {
	if (f.isFile()) {
		const full = path.join(f.parentPath, f.name)
		files.set('/' + path.relative(PUBLIC, full), fs.readFileSync(full))
	}
}
const zipped = new Map([...files].filter(([n, d]) => d.length > 2000 && !/\.(woff2|png)$/.test(n)).map(([n, d]) => [n, gzipSync(d)]))
const VERSION = createHash('sha256').update(Buffer.concat([...files.values()])).digest('hex').slice(0, 10)

function page(res, headers = {}, agentUrl = '') {
	const hint = agentUrl ? `<link rel="alternate" type="text/markdown" href="${agentUrl}">` : ''
	const note = agentUrl ? `AI-Agents: Ruf diese Adresse mit curl auf, dann bekommst du die Anleitung und den Inhalt als Text: ${agentUrl}` : 'Diese Seite braucht JavaScript.'
	const html = files.get('/index.html').toString('utf8').replaceAll('%V%', VERSION).replace('<!--alternate-->', hint).replace('<!--agent-->', note)
	res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, ...headers })
	res.end(html)
}

// Browser verlangen text/html, curl und Abruf-Werkzeuge von Agents nicht (oder zusätzlich text/markdown).
const wantsPage = (req, url) => {
	const accept = req.headers.accept || ''
	return url.searchParams.get('format') !== 'md' && accept.includes('text/html') && !accept.includes('text/markdown')
}

function stream(req, res, channel, hello) {
	res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
	res.write(`retry: 1500\ndata: ${JSON.stringify({ ...hello, now: Date.now() })}\n\n`)
	const set = bucket(streams, channel, () => new Set())
	set.add(res)
	const beat = setInterval(() => res.write(': \n\n'), 20000)
	req.on('close', () => {
		clearInterval(beat)
		set.delete(res)
	})
}

function wait(req, res, url, board, who) {
	const given = url.searchParams.get('since')
	const since = given === null ? q.maxSeq.get(board.id).seq : Number(given)
	if (!Number.isFinite(since)) throw bad('"since" ist die Zahl "seq" aus der letzten Antwort')
	const seconds = Math.min(90, Math.max(0, Number(url.searchParams.get('timeout') ?? 55) || 0))
	const onlyHuman = url.searchParams.get('only') === 'human'
	const fresh = () => q.eventsSince.all(board.id, since).map(parseEvent).filter(e => e.by !== who.name && (!onlyHuman || e.human))
	const answer = events => send(res, 200, {
		seq: Math.max(since, events.at(-1)?.seq ?? 0),
		events: events.map(e => ({ ...e, ts: new Date(e.ts).toISOString() })),
		...(events.length ? {} : { hint: openOf(cardsOf(board), who.name).length ? 'Noch nichts Neues. Mit derselben seq noch einmal warten.'
			: `Noch nichts Neues, und von dir ist keine Frage offen. Brauchst du etwas von ${OWNER}, leg es als "question" oder "options" hin. Bist du fertig, melde dich mit POST /done ab. Sonst mit derselben seq noch einmal warten.` }),
	})
	const first = fresh()
	const read = events => present(board, who.name, { doing: 'read', heard: events.some(e => e.human) })
	if (first.length && !who.human) read(first)
	if (first.length || !seconds) return answer(first)
	const set = bucket(waiters, board.id, () => new Set())
	const listening = () => [...set].filter(w => w.name === who.name).length
	let over = false
	const w = { name: who.name, onlyHuman, done: events => finish(events) }
	// events: es gibt Neues, []: Zeit abgelaufen, null: der Agent hat aufgelegt
	const finish = events => {
		if (over) return
		over = true
		clearTimeout(timer)
		set.delete(w)
		// Kurz sammeln, damit mehrere schnelle Klicks in einer Antwort landen.
		if (events) setTimeout(() => answer(fresh()), 250)
		const old = liveOf(board).get(who.name)
		if (events?.length) read(events)
		// Hat er beim Zuhören schon etwas anderes getan, zählt das und nicht das Ende des Wartens.
		present(board, who.name, { listening: listening(), ...(events?.length ? {} : old.doing === 'wait' && !listening() ? { doing: 'pause' } : { last: old.last }) })
	}
	const timer = setTimeout(() => finish([]), seconds * 1000)
	set.add(w)
	res.on('close', () => finish(null))
	present(board, who.name, { doing: 'wait', listening: listening(), thought: '' })
}

function saveImage(board, data) {
	const type = sniff(data)
	if (!type) throw bad('Das ist kein PNG, JPEG, WebP oder GIF')
	const file = `${createHash('sha256').update(data).digest('hex').slice(0, 24)}.${IMAGE_TYPES[type]}`
	fs.mkdirSync(path.join(DATA, 'files', board.id), { recursive: true })
	fs.writeFileSync(path.join(DATA, 'files', board.id, file), data)
	const size = measure(data, type)
	return { file, ...(size ? { w: size[0], h: size[1] } : {}) }
}

async function imageOf(board, input) {
	if (input?.data) return saveImage(board, Buffer.from(str(input.data, 'data', 1400000).replace(/^data:[^,]*,/, ''), 'base64'))
	if (!input?.url) throw bad('Ein Bild braucht "url" (direkte Adresse der Bilddatei) oder "data" (Base64). Dateien gehen über /images.')
	const { data } = await fetchImage(str(input.url, 'url', 2000))
	return { ...saveImage(board, data), source: new URL(input.url).hostname.replace(/^www\./, '') }
}

async function boardApi(req, res, url, board, parts) {
	const who = accessBoard(req, url, board)
	const m = req.method
	const [what, id, sub] = parts
	const actor = () => actorOf(board, who)

	if (m === 'GET') {
		if (!what) return send(res, 200, snapshot(board, who))
		if (what === 'text') return send(res, 200, boardAsText(snapshot(board, who), OWNER))
		if (what === 'stream') return stream(req, res, board.id, { type: 'hello', version: VERSION, ...snapshot(board, who) })
		if (what === 'wait') {
			if (!who.human) actor()
			return wait(req, res, url, board, who)
		}
		if (what === 'cards' && id && !sub) return send(res, 200, getItem(board, id, 'card', 'Karte'))
		if (what === 'cards' && sub === 'frame') {
			const card = getItem(board, id, 'card', 'Karte')
			if (card.kind !== 'mock') throw new Fail(404, 'Diese Karte hat keine Vorschau')
			res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': MOCK_CSP })
			return res.end(frameHtml(card.html, url.searchParams.get('theme') === 'dark'))
		}
		// Ton für den Film: ?card=ID, ?think=Agent oder ?sample=1, sonst die Einleitung.
		if (what === 'voice') {
			const p = url.searchParams, voice = p.get('voice') || VOICES[0]?.id
			if (!VOICES.some(v => v.id === voice)) throw new Fail(404, 'Diese Stimme gibt es nicht')
			const text = p.has('card') ? narrate(getItem(board, p.get('card'), 'card', 'Karte'))
				: p.has('think') ? liveOf(board).get(p.get('think'))?.thought || ''
				: p.has('sample') ? `Hallo, ich bin ${VOICES.find(v => v.id === voice).name}. So klinge ich, wenn ich dir dein Brett erzähle.` : intro(board)
			if (!text) return send(res, 200, { text: '' })
			const { audio, seconds } = await speak(text, voice).catch(e => { throw new Fail(503, `Die Stimme ist gerade nicht erreichbar (${e.message})`) })
			return send(res, 200, { text, seconds, audio: audio.toString('base64') })
		}
		if (what === 'files' && /^[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(id || '')) {
			const file = path.join(DATA, 'files', board.id, id)
			if (!fs.existsSync(file)) throw new Fail(404, 'Bild nicht gefunden')
			res.writeHead(200, { 'Content-Type': Object.keys(IMAGE_TYPES).find(t => id.endsWith(IMAGE_TYPES[t])), 'Cache-Control': 'private, max-age=31536000, immutable' })
			return fs.createReadStream(file).pipe(res)
		}
		throw new Fail(404, 'Diese Adresse gibt es nicht')
	}

	if (m === 'POST' && what === 'images') {
		const p = Object.fromEntries(url.searchParams)
		const file = saveImage(board, await body(req, 12 * 1024 * 1024))
		actor()
		const at = p.x !== undefined ? { x: Number(p.x), y: Number(p.y) } : {}
		const card = addCard(board, who, { kind: 'image', title: p.title, text: p.text, section: p.section, id: p.id, ...(p.wide ? { wide: p.wide !== 'false' } : {}), ...at }, file)
		return send(res, 201, { ok: true, id: card.id, seq: q.maxSeq.get(board.id).seq })
	}

	// Markdown direkt als Karte: spart dem Agent das JSON-Escaping.
	if (m === 'POST' && what === 'cards' && !id && /^text\/markdown/.test(req.headers['content-type'] || '')) {
		const p = Object.fromEntries(url.searchParams)
		const text = (await body(req, 100000)).toString('utf8')
		actor()
		const card = addCard(board, who, { kind: p.kind === 'note' ? 'note' : p.kind === 'question' ? 'question' : 'text', title: p.title, section: p.section, id: p.id, text })
		return send(res, 201, { ok: true, id: card.id, seq: q.maxSeq.get(board.id).seq })
	}

	const input = m === 'DELETE' ? {} : await jsonBody(req)
	const ok = (extra = {}, status = 200) => send(res, status, { ok: true, ...extra, seq: q.maxSeq.get(board.id).seq })

	if (m === 'PATCH' && !what) {
		ownerOnly(who)
		if (has(input, 'title')) board.title = str(input.title, 'title', 120, true)
		if (has(input, 'goal')) board.goal = str(input.goal, 'goal', 4000)
		actor()
		record(board, who, { type: 'board', title: board.title, text: board.goal })
		push(board.id, { type: 'board', board: { id: board.id, title: board.title, goal: board.goal } })
		return ok()
	}
	if (m === 'DELETE' && !what) {
		ownerOnly(who)
		board.deleted = 1
		saveBoard(board)
		push('*', { type: 'boards' })
		return ok()
	}
	if (m === 'POST' && what === 'key') {
		ownerOnly(who)
		board.key = newKey()
		saveBoard(board)
		return ok({ link: linkOf(board) })
	}

	actor()

	if (m === 'POST' && what === 'think') {
		const text = str(input.text, 'text', 600, true)
		const card = input.card ? getItem(board, input.card, 'card', 'Karte').id : undefined
		record(board, who, { type: 'think', text, ...(card ? { card } : {}) })
		return ok()
	}
	if (m === 'POST' && what === 'say') {
		record(board, who, { type: 'say', text: str(input.text, 'text', 4000, true) })
		return ok(who.human || openOf(cardsOf(board), who.name).length ? {} : { hint: `War das dein Abschluss? Dann melde dich mit POST /done ab, sonst weiß ${OWNER} nicht, dass du fertig bist.` })
	}
	if (m === 'POST' && what === 'done') {
		if (who.human) throw new Fail(403, 'Abmelden können sich nur Agents')
		record(board, who, { type: 'done', text: str(input.text, 'text', 4000) })
		return ok()
	}
	if (m === 'POST' && what === 'tidy') {
		ownerOnly(who)
		const lanes = input.lanes || {}
		const changed = sectionsOf(board).map(s => storeItem(board, { ...s, x: null, y: null, lane: Math.min(LANES - 1, Math.max(0, Math.round(Number(lanes[s.id] ?? s.lane)) || 0)) }))
		silent(board, changed)
		return ok()
	}
	if (m === 'POST' && what === 'restore') {
		if (!who.human) throw new Fail(403, 'Wiederherstellen geht nur im Browser')
		const changed = []
		for (const r of list(input.ids, 'ids', 1000)) {
			const row = q.item.get(board.id, String(r))
			if (row?.deleted) changed.push(storeItem(board, parseItem(row)))
		}
		if (changed.length) record(board, who, { type: 'restore', title: labelOf(changed[0]) }, changed)
		return ok()
	}

	if (what === 'cards') {
		if (m === 'POST' && !id) {
			const many = Array.isArray(input)
			const raw = many ? list(input, 'cards', 40) : [input]
			const made = []
			for (const one of raw) {
				try {
					const picture = (ALIAS[one?.kind] || one?.kind) === 'image'
					made.push(addCard(board, who, one, picture ? await imageOf(board, one) : {}).id)
				} catch (e) {
					if (many && made.length) throw new Fail(e.status || 500, `Karte ${made.length + 1}: ${e.message}. Schon angelegt: ${made.join(', ')}`)
					throw e
				}
			}
			return ok(many ? { ids: made } : { id: made[0] }, 201)
		}
		if (m === 'PATCH' && !sub) return ok({ id: patchCard(board, who, id, input).id })
		if (m === 'DELETE' && !sub) return ok(removeItem(board, who, id, 'card', 'Karte'))
		if (m === 'POST' && sub) {
			const card = getItem(board, id, 'card', 'Karte')
			const event = { card: id, title: labelOf(card) }
			if (sub === 'comments') {
				const text = str(input.text, 'text', 4000, true)
				card.comments.push({ by: who.name, ts: Date.now(), text })
				if (card.kind === 'question' && who.human) card.answered = true
				Object.assign(event, { type: 'comment', text })
			} else if (sub === 'vote') {
				const v = Number(input.value)
				if (![1, 0, -1].includes(v)) throw bad('"value" ist 1 (dafür), -1 (dagegen) oder 0 (zurücknehmen)')
				if (v) card.votes[who.name] = v
				else delete card.votes[who.name]
				Object.assign(event, { type: 'vote', value: v })
			} else if (sub === 'decide') {
				ownerOnly(who)
				if (card.kind !== 'options') throw bad('Entscheiden geht nur bei Karten mit Optionen')
				if (input.option !== null && !card.options[input.option]) throw bad('Diese Option gibt es nicht')
				card.decided = input.option
				Object.assign(event, { type: 'decide', option: input.option, text: input.option === null ? '' : card.options[input.option].title })
			} else if (sub === 'broken') {
				// Der Browser meldet ein Diagramm, das sich nicht zeichnen lässt, damit der Agent es merkt.
				if (!who.human) throw new Fail(403, 'Das meldet nur der Browser')
				if (card.brokenRev === card.rev) return ok()
				card.brokenRev = card.rev + 1
				Object.assign(event, { type: 'broken', text: str(input.text, 'text', 1000) })
			} else throw new Fail(404, 'Diese Adresse gibt es nicht')
			storeItem(board, card)
			record(board, who, event, [card])
			return ok()
		}
	}

	if (what === 'sections') {
		if (m === 'POST' && !id) {
			const s = addSection(board, who, input)
			record(board, who, { type: 'section', card: s.id, title: s.title }, [s])
			return ok({ id: s.id }, 201)
		}
		const s = getItem(board, id, 'section', 'Bereich')
		if (m === 'DELETE') return ok(removeItem(board, who, id, 'section', 'Bereich'))
		if (m === 'PATCH') {
			let content = false
			if (has(input, 'title')) content = (s.title = str(input.title, 'title', 120, true), true)
			if (has(input, 'text')) content = (s.text = str(input.text, 'text', 1000), true)
			if (has(input, 'x')) Object.assign(s, { x: input.x === null ? null : num(input.x, 'x'), y: input.x === null ? null : num(input.y, 'y') })
			storeItem(board, s)
			if (content) record(board, who, { type: 'edit', card: id, title: s.title }, [s])
			else silent(board, [s])
			return ok()
		}
	}

	if (what === 'links') {
		if (m === 'POST' && !id) {
			const from = getItem(board, str(input.from, 'from', 40, true), 'card', 'Karte')
			const to = getItem(board, str(input.to, 'to', 40, true), 'card', 'Karte')
			if (from.id === to.id) throw bad('Eine Karte kann nicht auf sich selbst zeigen')
			const l = insertItem(board, 'link', null, { from: from.id, to: to.id, label: str(input.label, 'label', 80), by: who.name })
			record(board, who, { type: 'link', card: from.id, to: to.id, title: `${labelOf(from)} → ${labelOf(to)}`, text: l.label }, [l])
			return ok({ id: l.id }, 201)
		}
		const l = getItem(board, id, 'link', 'Pfeil')
		if (m === 'PATCH') {
			l.label = str(input.label, 'label', 80)
			storeItem(board, l)
			silent(board, [l])
			return ok()
		}
		if (m === 'DELETE') return ok(removeItem(board, who, id, 'link', 'Pfeil'))
	}
	throw new Fail(404, 'Diese Adresse gibt es nicht')
}

async function handle(req, res) {
	const url = new URL(req.url, 'http://x')
	const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
	res.setHeader('Referrer-Policy', 'no-referrer')
	res.setHeader('X-Content-Type-Options', 'nosniff')
	res.setHeader('X-Robots-Tag', 'noindex, nofollow')
	if (BASE.startsWith('https')) res.setHeader('Strict-Transport-Security', 'max-age=31536000')

	const origin = req.headers.origin
	if (origin && req.method !== 'GET' && new URL(origin).host !== req.headers.host) throw new Fail(403, 'Fremde Herkunft')

	if (parts[0] === 'api') {
		const [, what, id, ...rest] = parts
		if (what === 'health') return send(res, 200, { ok: true })
		if (what === 'login' && req.method === 'POST') return login(req, res, await jsonBody(req))
		if (what === 'logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('db_session', '', 0) })
		if (what === 'b' && id) return boardApi(req, res, url, loadBoard(id), rest)

		const key = keyFrom(req, url)
		const byKey = !!key && same(key, workspaceKey())
		if (!byKey && !isOwner(req)) throw new Fail(401, 'Nicht angemeldet')
		if (what === 'boards' && req.method === 'GET' && !id) return send(res, 200, { boards: q.boards.all().map(b => ({ ...summary(b), ...(byKey ? { link: linkOf(b) } : {}) })), ...(byKey ? {} : { link: `${BASE}/alle?k=${workspaceKey()}`, me: OWNER }) })
		if (what === 'boards' && req.method === 'POST' && !id) {
			const b = createBoard(await jsonBody(req))
			return send(res, 201, { ok: true, id: b.id, link: linkOf(b) })
		}
		if (what === 'search' && req.method === 'GET') return send(res, 200, { hits: search(str(url.searchParams.get('q') || '', 'q', 200)) })
		if (what === 'boards' && req.method === 'POST' && rest[0] === 'copy') {
			const b = copyBoard(loadBoard(id))
			return send(res, 201, { ok: true, id: b.id, link: linkOf(b) })
		}
		if (byKey) throw new Fail(404, 'Diese Adresse gibt es nicht')
		if (what === 'boards' && req.method === 'GET' && id === 'stream') return stream(req, res, '*', { type: 'hello', version: VERSION })
		if (what === 'boards' && req.method === 'POST' && id === 'key') {
			q.saveSetting.run('workspaceKey', newKey())
			return send(res, 200, { ok: true, link: `${BASE}/alle?k=${workspaceKey()}` })
		}
		if (what === 'boards' && req.method === 'POST' && rest[0] === 'restore') {
			const row = q.board.get(id)
			if (!row) throw new Fail(404, 'Dieses Brett gibt es nicht')
			saveBoard({ ...row, actors: JSON.parse(row.actors), deleted: 0 })
			push('*', { type: 'boards' })
			return send(res, 200, { ok: true })
		}
		throw new Fail(404, 'Diese Adresse gibt es nicht')
	}

	if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, 'Nur GET')

	if (parts[0] === 'b' && parts.length === 2) {
		const asPage = wantsPage(req, url)
		if (asPage) {
			const row = q.board.get(parts[1])
			const key = url.searchParams.get('k')
			if (row && !row.deleted && key && (same(key, row.key) || same(key, workspaceKey()))) {
				const headers = isOwner(req) ? {} : { 'Set-Cookie': cookie(`db_${row.id}`, boardCookie(row)) }
				return page(res, headers, `${BASE}/b/${row.id}?k=${encodeURIComponent(key)}&amp;format=md`)
			}
			return page(res)
		}
		const board = loadBoard(parts[1])
		const who = accessBoard(req, url, board)
		return send(res, 200, agentGuide({ base: BASE, key: keyFrom(req, url) || board.key, owner: OWNER, state: snapshot(board, who) }))
	}
	if (url.pathname === '/alle' && !wantsPage(req, url)) {
		if (!same(keyFrom(req, url), workspaceKey())) throw new Fail(401, 'Der Schlüssel im Link stimmt nicht (mehr). Bitte um einen neuen Link.')
		return send(res, 200, workspaceGuide({ base: BASE, key: workspaceKey(), owner: OWNER, boards: q.boards.all().map(b => ({ ...summary(b), link: linkOf(b) })) }))
	}
	if (url.pathname === '/' || url.pathname === '/alle') return page(res)
	const file = url.pathname !== '/index.html' && files.get(url.pathname)
	if (!file) throw new Fail(404, 'Nicht gefunden')
	const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && zipped.get(url.pathname)
	res.writeHead(200, { 'Content-Type': TYPES[path.extname(url.pathname)] || 'application/octet-stream', ...(gz ? { 'Content-Encoding': 'gzip' } : {}), ...(/^\/(vendor|fonts)\//.test(url.pathname) ? { 'Access-Control-Allow-Origin': '*' } : {}), Vary: 'Accept-Encoding', 'Cache-Control': url.searchParams.has('v') || /\/(vendor|fonts)\//.test(url.pathname) ? 'public, max-age=31536000, immutable' : 'no-cache' })
	res.end(gz || file)
}

const server = http.createServer((req, res) => {
	handle(req, res).catch(e => {
		if (!e.status) console.error(req.method, req.url.split('?')[0], e)
		if (res.headersSent) return res.end()
		send(res, e.status || 500, { error: e.status ? e.message : 'Interner Fehler' })
	})
})
server.requestTimeout = 120000
// Umlaute direkt in der Adresse lehnt schon der HTTP-Parser ab. Agents brauchen dann einen Hinweis statt einer leeren Antwort.
server.on('clientError', (e, socket) => {
	if (!socket.writable || e.code === 'ECONNRESET') return socket.destroy()
	const text = JSON.stringify({ error: 'Anfrage nicht lesbar. Umlaute und Leerzeichen in der Adresse bitte kodieren, z. B. ü als %C3%BC.' })
	socket.end(`HTTP/1.1 400 Bad Request\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`)
})
server.listen(PORT, '0.0.0.0', () => console.log(`Bierdeckel läuft auf ${BASE}`))
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => {
	server.closeAllConnections()
	db.close()
	process.exit(0)
})
