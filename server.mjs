// Bierdeckel: Whiteboards, auf denen Mensch und AI-Agents live zusammen denken.
// Node ohne Abhängigkeiten. Daten in DATA_DIR (bierdeckel.db, files/, session.key).
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { fetchImage, measure, sniff, IMAGE_TYPES } from './images.mjs'
import { ROLES, refuse } from './shares.mjs'
import { VOICES, narrate, intro, speak } from './voice.mjs'
import { agentGuide, workspaceGuide, boardAsText } from './guide.mjs'
import { DE } from './messages-de.mjs'
import { TYPES as TABLE_TYPES, MAX as TABLE, letter, address, parseAddress, readInput, guessColumn } from './public/sheet.js'

const PORT = Number(process.env.PORT || 8000)
const DATA = process.env.DATA_DIR || './data'
const PASSWORD = process.env.APP_PASSWORD
const OWNER = process.env.OWNER_NAME || 'Chef'
const BASE = (process.env.BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '')
const PUBLIC = path.join(import.meta.dirname, 'public')
const COLORS = 6
const THINK = 300
const LANES = 3
const KINDS = ['note', 'text', 'question', 'options', 'diagram', 'chart', 'steps', 'mock', 'image', 'svg', 'mindmap', 'matrix', 'stats', 'table']
const ALIAS = { html: 'mock', drawing: 'svg', img: 'image', kpi: 'stats', list: 'steps', sheet: 'table', spreadsheet: 'table' }
const WIDE = new Set(['options', 'diagram', 'chart', 'mock', 'image', 'svg', 'mindmap', 'matrix', 'stats', 'table'])


// In der Datenbank stehen Schlüssel: Nur dieser Benutzer darf sie lesen.
process.umask(0o077)
fs.mkdirSync(path.join(DATA, 'files'), { recursive: true })
const keyFile = path.join(DATA, 'session.key')
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
const SESSION_KEY = fs.readFileSync(keyFile, 'utf8').trim()

const db = new DatabaseSync(path.join(DATA, 'bierdeckel.db'))
for (const f of fs.readdirSync(DATA)) if (/\.db|\.key$/.test(f)) try { fs.chmodSync(path.join(DATA, f), 0o600) } catch { /* gehört jemand anderem */ }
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
	CREATE TABLE IF NOT EXISTS shares (
		id TEXT PRIMARY KEY, board TEXT NOT NULL REFERENCES boards(id), key TEXT NOT NULL, name TEXT NOT NULL,
		role TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER, seen INTEGER
	);
	CREATE TABLE IF NOT EXISTS users (
		id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL, hash TEXT NOT NULL,
		admin INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER, blocked INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS invites (
		code TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, created INTEGER NOT NULL,
		expires INTEGER, used INTEGER, user TEXT
	);
	CREATE INDEX IF NOT EXISTS events_board ON events (board, seq);
`)
// Ältere Datenbanken kennen noch keine Besitzer und keine Zugänge für Konten.
const columns = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name)
if (!columns('boards').includes('owner')) db.exec('ALTER TABLE boards ADD COLUMN owner TEXT')
if (!columns('shares').includes('user')) db.exec('ALTER TABLE shares ADD COLUMN user TEXT')
// Öffentliche Bretter: Jeder mit der Adresse darf zuschauen, ohne Konto und ohne Schlüssel.
if (!columns('boards').includes('public')) db.exec('ALTER TABLE boards ADD COLUMN public INTEGER NOT NULL DEFAULT 0')
// Sprache, in der jemand den Bierdeckel benutzt. Bis Version 1.1 gab es nur Deutsch.
// Zugänge, die sich jemand über die öffentliche Adresse selbst geholt hat. Sie gelten nur, solange das Brett öffentlich ist.
if (!columns('shares').includes('open')) db.exec('ALTER TABLE shares ADD COLUMN open INTEGER NOT NULL DEFAULT 0')
if (!columns('users').includes('lang')) db.exec("ALTER TABLE users ADD COLUMN lang TEXT; UPDATE users SET lang = 'de'")
db.exec('CREATE INDEX IF NOT EXISTS shares_user ON shares (user); CREATE INDEX IF NOT EXISTS boards_owner ON boards (owner)')

const q = {
	setPublic: db.prepare('UPDATE boards SET public = ? WHERE id = ?'),
	setting: db.prepare('SELECT value FROM settings WHERE name = ?'),
	saveSetting: db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value'),
	boards: db.prepare('SELECT * FROM boards WHERE deleted = 0 AND owner = ? ORDER BY updated DESC'),
	sharedBoards: db.prepare('SELECT b.*, s.role AS role, s.expires AS until FROM boards b JOIN shares s ON s.board = b.id WHERE b.deleted = 0 AND s.user = ? AND (s.open = 0 OR b.public != 0) ORDER BY b.updated DESC'),
	countBoards: db.prepare('SELECT COUNT(*) AS n FROM boards WHERE deleted = 0 AND owner = ?'),
	board: db.prepare('SELECT * FROM boards WHERE id = ?'),
	addBoard: db.prepare('INSERT INTO boards (id, title, goal, key, created, updated, owner) VALUES (?, ?, ?, ?, ?, ?, ?)'),
	saveBoard: db.prepare('UPDATE boards SET title = ?, goal = ?, key = ?, actors = ?, counter = ?, updated = ?, deleted = ? WHERE id = ?'),
	items: db.prepare('SELECT * FROM items WHERE board = ? AND deleted = 0 ORDER BY rowid'),
	item: db.prepare('SELECT * FROM items WHERE board = ? AND id = ?'),
	addItem: db.prepare('INSERT INTO items (board, id, type, data) VALUES (?, ?, ?, ?)'),
	saveItem: db.prepare('UPDATE items SET data = ?, deleted = ? WHERE board = ? AND id = ?'),
	addEvent: db.prepare('INSERT INTO events (board, ts, data) VALUES (?, ?, ?)'),
	eventsSince: db.prepare('SELECT * FROM events WHERE board = ? AND seq > ? ORDER BY seq LIMIT 300'),
	lastEvents: db.prepare('SELECT * FROM (SELECT * FROM events WHERE board = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq'),
	shares: db.prepare('SELECT * FROM shares WHERE board = ? ORDER BY created, rowid'),
	addShare: db.prepare('INSERT INTO shares (id, board, key, name, role, created, expires, user, open) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
	setOpenRoles: db.prepare('UPDATE shares SET role = ? WHERE board = ? AND open = 1'),
	saveShare: db.prepare('UPDATE shares SET role = ?, expires = ? WHERE id = ?'),
	seeShare: db.prepare('UPDATE shares SET seen = ? WHERE id = ?'),
	dropShare: db.prepare('DELETE FROM shares WHERE id = ?'),
	maxSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE board = ?'),
	users: db.prepare('SELECT * FROM users ORDER BY created, rowid'),
	user: db.prepare('SELECT * FROM users WHERE id = ?'),
	userByHandle: db.prepare('SELECT * FROM users WHERE handle = ?'),
	findUsers: db.prepare(`SELECT id, handle, name FROM users WHERE blocked = 0 AND id != ? AND (handle LIKE ? ESCAPE '!' OR name LIKE ? ESCAPE '!') ORDER BY handle LIKE ? ESCAPE '!' DESC, handle LIMIT 8`),
	addUser: db.prepare('INSERT INTO users (id, handle, name, hash, admin, key, created) VALUES (?, ?, ?, ?, ?, ?, ?)'),
	saveUser: db.prepare('UPDATE users SET name = ?, hash = ?, admin = ?, key = ?, blocked = ? WHERE id = ?'),
	invites: db.prepare('SELECT * FROM invites ORDER BY created DESC'),
	invite: db.prepare('SELECT * FROM invites WHERE code = ?'),
	addInvite: db.prepare('INSERT INTO invites (code, note, by, created, expires) VALUES (?, ?, ?, ?, ?)'),
	useInvite: db.prepare('UPDATE invites SET used = ?, user = ? WHERE code = ? AND used IS NULL'),
	dropInvite: db.prepare('DELETE FROM invites WHERE code = ? AND used IS NULL'),
}

const newKey = () => randomBytes(18).toString('base64url')

// ---------------------------------------------------------------- Konten

// Jedes Konto hat einen festen @handle. Der erste Nutzer ist der bisherige Besitzer und verwaltet die Instanz.
const HANDLE = /^[a-z0-9_]{2,24}$/
const RESERVED = new Set(['admin', 'agent', 'agents', 'gast', 'api', 'alle', 'system', 'root', 'bierdeckel', 'support', 'hilfe', 'help', 'null', 'undefined', 'everyone', 'jeder'])
const SCRYPT = { N: 16384, r: 8, p: 1 }
const hashSync = pw => {
	const salt = randomBytes(16).toString('base64url')
	return `scrypt$${salt}$${scryptSync(String(pw), salt, 32, SCRYPT).toString('base64url')}`
}
const hashPassword = pw => new Promise((resolve, reject) => {
	const salt = randomBytes(16).toString('base64url')
	scrypt(String(pw), salt, 32, SCRYPT, (e, out) => e ? reject(e) : resolve(`scrypt$${salt}$${out.toString('base64url')}`))
})
// Ohne Konto wird trotzdem gerechnet, damit die Antwortzeit nicht verrät, ob es den Namen gibt.
const DUMMY = hashSync(randomBytes(8).toString('hex'))
const checkPassword = (pw, stored = DUMMY) => new Promise(resolve => {
	const [, salt, want] = stored.split('$')
	scrypt(String(pw), salt, 32, SCRYPT, (e, out) => resolve(!e && timingSafeEqual(out, Buffer.from(want, 'base64url'))))
})
const handleFrom = text => String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24)

if (!q.users.all().length) {
	if (!PASSWORD) {
		console.error('APP_PASSWORD fehlt: Damit wird beim ersten Start das Admin-Konto angelegt.')
		process.exit(1)
	}
	let handle = handleFrom(process.env.OWNER_HANDLE || OWNER)
	if (!HANDLE.test(handle)) handle = 'admin'
	// Der Agent-Link für alle Bretter bleibt derselbe wie vor den Konten.
	q.addUser.run(randomBytes(6).toString('hex'), handle, OWNER, hashSync(PASSWORD), 1, q.setting.get('workspaceKey')?.value || newKey(), Date.now())
	q.saveSetting.run('legacyLogin', '1')
	console.log(`Admin-Konto @${handle} angelegt`)
}
const firstAdmin = () => q.users.all().find(u => u.admin)
db.prepare('UPDATE boards SET owner = ? WHERE owner IS NULL').run(firstAdmin().id)
if (!q.setting.get('registration')) q.saveSetting.run('registration', process.env.REGISTRATION === 'public' ? 'public' : 'private')
const registration = () => q.setting.get('registration').value
// Früher gespeicherte Anmeldezeiten löschen. Die Spalte bleibt leer.
db.exec('UPDATE users SET seen = NULL WHERE seen IS NOT NULL')

// ---------------------------------------------------------------- Hilfen

// Meldungen stehen englisch im Code, mit {platzhaltern}. Browser, die Deutsch wollen, bekommen sie übersetzt (messages.mjs).
class Fail extends Error {
	constructor(status, message, vars) {
		super(fill(message, vars))
		this.status = status
		this.template = message
		this.vars = vars
	}
}
const bad = (message, vars) => new Fail(400, message, vars)
const fill = (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(vars[k] instanceof Error ? vars[k].message : vars[k]) : m) : text
// Sprache der Antwort: Deutsch nur, wenn die erste gewünschte Sprache Deutsch ist. Agents (curl) schicken keine, sie bekommen Englisch.
const langOf = req => /^\s*de\b/i.test(req?.headers?.['accept-language'] || '') ? 'de' : 'en'
// Was der Server selbst aufs Brett schreibt, steht in der Sprache des Besitzers.
const WORDS = {
	de: { ideas: 'Ideen', image: 'Bild', card: 'Karte', copy: 'Kopie', guest: 'Gast', visitor: 'Besuch', open: 'offen', doing: 'läuft', done: 'erledigt' },
	en: { ideas: 'Ideas', image: 'Image', card: 'Card', copy: 'copy', guest: 'Guest', visitor: 'Visitor', open: 'open', doing: 'in progress', done: 'done' },
}
const boardLang = board => (board?.owner && q.user.get(board.owner)?.lang) || 'en'
const word = (board, key) => WORDS[boardLang(board)]?.[key] ?? WORDS.en[key]
// Browser schicken ihre Sprache mit, Agents nicht. Nur dann merken, was die Person eingestellt hat.
function noteLang(req, user) {
	if (!user || !req.headers['accept-language'] || req.headers['x-agent']) return
	const lang = langOf(req)
	if (user.lang !== lang) db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, user.id)
}
function say(req, text, vars) {
	if (text instanceof Error) [text, vars] = [text.template ?? text.message, text.vars]
	if (langOf(req) !== 'de') return fill(text, vars)
	const de = vars && Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v instanceof Error ? say(req, v) : typeof v === 'string' && DE[v] ? DE[v] : v]))
	return fill(DE[text] ?? text, de)
}
const sha = s => createHash('sha256').update(String(s)).digest()
const same = (a, b) => timingSafeEqual(sha(a), sha(b))
// Alter Anmelde-Cookie aus der Zeit vor den Konten. Gilt, bis das Admin-Konto sein Passwort ändert.
const sessionToken = PASSWORD && createHmac('sha256', SESSION_KEY).update(`owner:${PASSWORD}`).digest('base64url')
// Das Passwort steckt im Cookie mit drin: Wer es ändert, meldet alle anderen Geräte ab.
const userToken = u => `${u.id}.${createHmac('sha256', SESSION_KEY).update(`user:${u.id}:${u.hash}`).digest('base64url')}`
const boardCookie = board => createHmac('sha256', SESSION_KEY).update(`board:${board.id}:${board.key}`).digest('base64url')
const shareCookie = x => `${x.id}.${createHmac('sha256', SESSION_KEY).update(`share:${x.id}:${x.key}`).digest('base64url')}`

function str(value, name, max, required = false) {
	if (value === undefined || value === null) value = ''
	if (typeof value === 'number') value = String(value)
	if (typeof value !== 'string') throw bad('"{name}" must be text', { name })
	value = value.trim()
	if (required && !value) throw bad('"{name}" is missing', { name })
	if (value.length > max) throw bad('"{name}" is too long (at most {max} characters)', { name, max })
	return value
}

function list(value, name, max) {
	if (value === undefined || value === null) return []
	if (!Array.isArray(value)) throw bad('"{name}" must be a list', { name })
	if (value.length > max) throw bad('"{name}" has too many entries (at most {max})', { name, max })
	return value
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const num = (value, name) => {
	if (typeof value !== 'number' || !Number.isFinite(value)) throw bad('"{name}" must be a number', { name })
	if (Math.abs(value) > 1e15) throw bad('"{name}" is too large', { name })
	return Math.round(value * 1000) / 1000
}

// Eine Karte weit im Nichts macht die Übersicht für alle unbrauchbar.
const place = (value, name) => Math.min(1e5, Math.max(-1e5, num(value, name)))

// Unsichtbare Zeichen raus, sonst sieht „Mia“ mit Zusatz aus wie Mia.
const cleanName = name => [...String(name).normalize('NFKC').replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, 30).join('').trim()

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

// Alle Anfragen zusammen dürfen nicht mehr Speicher füllen, als der Dienst hat.
const ROOM = 64 * 1024 * 1024
let held = 0
function body(req, limit) {
	return new Promise((resolve, reject) => {
		const chunks = []
		let size = 0
		req.on('close', () => { held -= size; size = 0 })
		req.on('data', c => {
			size += c.length
			held += c.length
			if (size > limit || held > ROOM) {
				reject(size > limit ? new Fail(413, 'Too large (at most {kb} KB)', { kb: Math.round(limit / 1024) }) : new Fail(503, 'Too many uploads at once right now. Try again in a moment.'))
				req.resume()
				req.removeAllListeners('data')
			} else chunks.push(c)
		})
		req.on('end', () => resolve(Buffer.concat(chunks)))
		req.on('error', reject)
	})
}

const jsonBody = async (req, limit = 1024 * 1024) => parseJson(await body(req, limit))
function parseJson(data) {
	const raw = data.toString('utf8')
	if (!raw.trim()) return {}
	try {
		return JSON.parse(raw) ?? {}
	} catch (e) {
		throw bad('That is not valid JSON: {error}. Write line breaks inside text as \\n.', { error: e.message })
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

const lapsed = who => !!who.expires && who.expires <= Date.now()
function push(channel, data) {
	for (const res of streams.get(channel) || []) if (!res.writableEnded && !lapsed(res.who)) res.write(`data: ${JSON.stringify(data)}\n\n`)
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

const showPresent = present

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
	if (!row || row.deleted) throw new Fail(404, 'This board does not exist (anymore)')
	row.actors = JSON.parse(row.actors)
	return row
}

function saveBoard(b) {
	b.updated = Date.now()
	q.saveBoard.run(b.title, b.goal, b.key, JSON.stringify(b.actors), b.counter, b.updated, b.deleted, b.id)
}

function createBoard(input, owner) {
	const title = str(input.title, 'title', 120, true)
	const goal = str(input.goal, 'goal', 4000)
	const id = randomBytes(5).toString('hex')
	const now = Date.now()
	if (q.countBoards.get(owner.id).n >= 500) throw bad('More than 500 boards are not possible. Delete old ones first.')
	q.addBoard.run(id, title, goal, newKey(), now, now, owner.id)
	push('*', { type: 'boards' })
	return loadBoard(id)
}

// Kopie mit allen Karten, Pfeilen und Bildern, aber ohne Verlauf und mit eigenem Schlüssel.
function copyBoard(src, owner) {
	const b = createBoard({ title: `${src.title.slice(0, 110)} (${word(src, 'copy')})`, goal: src.goal }, owner)
	Object.assign(b, { actors: src.actors, counter: src.counter })
	for (const row of q.items.all(src.id)) q.addItem.run(b.id, row.id, row.type, row.data)
	const from = path.join(DATA, 'files', src.id)
	if (fs.existsSync(from)) fs.cpSync(from, path.join(DATA, 'files', b.id), { recursive: true })
	saveBoard(b)
	push('*', { type: 'boards' })
	return b
}

// Sucht in allen Brettern. Jedes Wort muss vorkommen, Treffer im Titel stehen vorn.
function search(text, user) {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean)
	if (!words.length) return []
	const hits = []
	for (const b of [...q.boards.all(user.id), ...sharedWith(user)]) {
		const all = t => words.every(w => t.toLowerCase().includes(w))
		if (all(b.title)) hits.push({ board: b.id, title: b.title, rank: 0 })
		for (const c of cardsOf(b)) {
			const title = labelOf(c, b)
			const rest = [c.text, ...(c.options || []).flatMap(o => [o.title, o.text]), ...(c.steps || []).map(x => x.text), ...c.comments.map(k => k.text)].filter(Boolean).join('\n')
			if (!all(`${title}\n${rest}`)) continue
			const line = rest.split('\n').find(l => words.some(w => l.toLowerCase().includes(w))) || ''
			hits.push({ board: b.id, boardTitle: b.title, card: c.id, kind: c.kind, by: c.by, title, line: line.slice(0, 160), rank: all(title) ? 1 : 2 })
		}
	}
	return hits.sort((a, b) => a.rank - b.rank).slice(0, 40)
}

const linkOf = b => `${BASE}/b/${b.id}?k=${b.key}`
const workspaceLink = u => `${BASE}/alle?k=${u.key}`

// Wem ein Brett gehört. Dessen Name steht in Anleitungen und Hinweisen statt eines festen Besitzers.
const ownerOf = board => q.user.get(board.owner) || firstAdmin()
const hostOf = board => ownerOf(board).name
// Geteilte Bretter, deren Zugang noch gilt.
const sharedWith = u => q.sharedBoards.all(u.id).filter(b => b.until === null || b.until > Date.now())
const userOut = u => ({ id: u.id, handle: u.handle, name: u.name })

const shareLink = x => `${BASE}/b/${x.board}?k=${x.key}`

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
		board: { id: board.id, title: board.title, goal: board.goal, created: board.created, updated: board.updated, public: pubOut(board) },
		// Gäste bekommen nur ihren eigenen Link zu sehen, nie den vollen.
		link: who.public ? `${BASE}/b/${board.id}` : who.role ? `${BASE}/b/${board.id}?k=${who.key}` : linkOf(board),
		me: who.name,
		owner: who.owner,
		host: hostOf(board),
		hostHandle: ownerOf(board).handle,
		...(who.role ? { role: who.role, share: who.share, expires: who.expires, member: !!who.user } : {}),
		...(who.public ? { visitor: true, ...(pubRole(board) !== 'view' ? { join: pubRole(board) } : {}) } : {}),
		...(who.open ? { joined: true } : {}),
		// Die Stimme kostet Rechenzeit auf einem eigenen Gerät; wer über die öffentliche Adresse kommt, bekommt den Film stumm.
		voices: who.public || who.open ? [] : VOICES,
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
		public: pubOut(board),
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
	if (!row || row.deleted || row.type !== type) throw new Fail(404, '{label} "{id}" does not exist on this board', { label, id })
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
	if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw bad('"id" may only contain a-z, 0-9 and - (at most 40 characters)')
	if (q.item.get(board.id, id)) throw new Fail(409, 'The id "{id}" is already taken. Use PATCH to change it.', { id })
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
	const data = { title, text: str(input.text, 'text', 1000), by: who.name, share: who.share, ts: Date.now(), order, lane: all.length % LANES, x: null, y: null }
	if (input.x !== undefined && input.x !== null) Object.assign(data, { x: place(input.x, 'x'), y: place(input.y, 'y') })
	return insertItem(board, 'section', input.id, data)
}

// Bereich per ID oder per Name; unbekannte Namen legen einen neuen Bereich an.
function findSection(board, who, wanted, created) {
	const name = str(wanted, 'section', 120) || word(board, 'ideas')
	const all = sectionsOf(board)
	const hit = all.find(s => s.id === name) || all.find(s => s.title.toLowerCase() === name.toLowerCase())
	if (hit) return hit
	const fresh = addSection(board, who, { title: name })
	created.push(fresh)
	return fresh
}

const STATUS = ['open', 'doing', 'done']
const CHARTS = ['bar', 'column', 'line', 'area', 'donut']

// ---------------------------------------------------------------- Tabellen

function cleanColumn(x, c, values) {
	if (typeof x === 'string' || x === null || x === undefined) x = { name: x }
	if (typeof x !== 'object' || Array.isArray(x)) throw bad('Each column is a string or an object with "name" and "type"')
	const name = str(x.name, 'columns.name', 60) || letter(c)
	const type = x.type ?? guessColumn(name, values).type
	if (!TABLE_TYPES.includes(type)) throw bad('"columns.type" is one of: {list}', { list: TABLE_TYPES.join(', ') })
	const col = { name, type }
	if (type === 'money') {
		col.currency = str(x.currency || guessColumn(name, values).currency || 'EUR', 'columns.currency', 3).toUpperCase()
		if (!/^[A-Z]{3}$/.test(col.currency)) throw bad('"currency" is a code like EUR, CHF or USD')
	}
	if (type === 'choice') {
		const given = x.options ?? guessColumn(name, values).options ?? [...new Set(values.filter(v => typeof v === 'string' && v.trim() && v[0] !== '=').map(v => v.trim()))]
		col.options = [...new Set(list(given.slice?.(0, 20) ?? given, 'columns.options', 20).map(o => str(o, 'columns.options', 40, true)))]
	}
	if (x.digits !== undefined && x.digits !== null) col.digits = Math.min(6, Math.max(0, Math.round(num(x.digits, 'columns.digits'))))
	if (x.bar === true && ['number', 'money', 'percent'].includes(type)) col.bar = true
	return col
}

function cleanCell(v, col, where) {
	if (v === undefined || v === null) return null
	if (typeof v === 'boolean') return v
	if (typeof v === 'number') return num(v, where)
	if (typeof v !== 'string') throw bad('{where}: a cell is a number, a string, true/false or null', { where })
	if (v.length > TABLE.cell) throw bad('{where} is too long (at most {max} characters)', { where, max: TABLE.cell })
	const out = readInput(v, col)
	return typeof out === 'number' ? num(out, where) : out
}

// Zeilen dürfen Listen sein oder Objekte mit den Spaltennamen als Schlüssel.
function tableData(columnsIn, rowsIn, trim = false) {
	const raw = list(rowsIn, 'rows', TABLE.rows)
	const cols = list(columnsIn, 'columns', TABLE.cols)
	if (!cols.length) throw bad('"columns" needs at least one column, e.g. ["Part", {"name":"Price","type":"money"}]')
	const names = cols.map(x => typeof x === 'string' ? x : x?.name)
	const asList = raw.map((r, i) => {
		if (Array.isArray(r)) {
			if (r.length > cols.length && !trim) throw bad('Row {row} has {n} values, but there are only {cols} columns', { row: i + 1, n: r.length, cols: cols.length })
			return r.slice(0, cols.length)
		}
		if (r && typeof r === 'object') return names.map(n => r[n] ?? null)
		throw bad('Row {row} must be a list of values', { row: i + 1 })
	})
	const columns = cols.map((x, c) => cleanColumn(x, c, asList.map(r => r[c])))
	const rows = asList.map((r, i) => columns.map((col, c) => cleanCell(r[c], col, `Zelle ${address(i, c)}`)))
	return { columns, rows }
}

function patchTable(card, input) {
	let next = { columns: card.columns, rows: card.rows }
	if (has(input, 'columns') || has(input, 'rows')) next = tableData(has(input, 'columns') ? input.columns : card.columns, has(input, 'rows') ? input.rows : card.rows, !has(input, 'rows'))
	const rows = next.rows.map(r => [...r])
	if (has(input, 'cells')) {
		if (!input.cells || typeof input.cells !== 'object' || Array.isArray(input.cells)) throw bad('"cells" is an object like {"B3": 12, "C3": "=B3*2"}')
		const keys = Object.keys(input.cells)
		if (keys.length > 5000) throw bad('"cells" has too many entries (at most 5000)')
		for (const k of keys) {
			const at = parseAddress(k)
			if (!at || at.c >= next.columns.length) throw bad('The cell "{cell}" does not exist. Columns go from A to {last}, rows start at 1 below the header', { cell: k, last: letter(next.columns.length - 1) })
			if (at.r >= TABLE.rows) throw bad('At most {n} rows', { n: TABLE.rows })
			while (rows.length <= at.r) rows.push(next.columns.map(() => null))
			rows[at.r][at.c] = cleanCell(input.cells[k], next.columns[at.c], `Zelle ${k}`)
		}
	}
	if (has(input, 'addRows')) {
		const more = tableData(next.columns, input.addRows).rows
		if (rows.length + more.length > TABLE.rows) throw bad('At most {n} rows', { n: TABLE.rows })
		rows.push(...more)
	}
	return { columns: next.columns, rows }
}

const checkChart = c => {
	if (c.chart === 'donut' && (!c.data || c.data.length > 8 || c.data.some(d => d.value < 0))) throw bad('"donut" needs "data" with at most 8 positive values')
}

// Prüft die Felder, die zur Art der Karte gehören. Bei PATCH nur die mitgeschickten.
function cardFields(kind, input, patch) {
	const out = {}
	const take = (name, fn) => {
		if (!patch || has(input, name)) out[name] = fn()
	}
	take('title', () => str(input.title, 'title', 200, !patch && !['note', 'text', 'image'].includes(kind)))
	take('text', () => str(input.text, 'text', 20000, kind === 'note'))
	if (has(input, 'speak')) out.speak = str(input.speak, 'speak', 700)
	if (!patch && kind === 'text' && !out.title && !out.text) throw bad('The card needs "title" or "text"')
	if (kind === 'options') {
		take('options', () => {
			const raw = list(input.options, 'options', 8)
			if (raw.length < 2) throw bad('"options" needs at least 2 entries, e.g. [{"title":"…","pros":["…"],"cons":["…"]}]')
			return raw.map(o => {
				if (typeof o === 'string') o = { title: o }
				if (!o || typeof o !== 'object') throw bad('Each option is a string or an object with "title"')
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
			if (!CHARTS.includes(out.chart)) throw bad('"type" is one of: {list}', { list: CHARTS.join(', ') })
		}
		const many = has(input, 'series')
		if (many) {
			out.labels = list(input.labels, 'labels', 60).map(l => str(l, 'labels', 80, true))
			out.series = list(input.series, 'series', 6).map(x => {
				const values = list(x?.values, 'series.values', 60).map(v => v === null ? null : num(v, 'series.values'))
				if (values.length !== out.labels.length) throw bad('Each entry in "series" needs exactly as many "values" as there are "labels"')
				return { name: str(x?.name, 'series.name', 60, true), values }
			})
			if (!out.series.length || !out.labels.length) throw bad('"labels" and "series" must not be empty')
			out.data = null
		} else take('data', () => {
			const raw = list(input.data, 'data', 60)
			if (!raw.length) throw bad('"data" needs entries, e.g. [{"label":"Today","value":12}]. For several series use "labels" and "series".')
			return raw.map(d => ({ label: str(d?.label, 'data.label', 80, true), value: num(d?.value, 'data.value') }))
		})
		if (has(input, 'data') && !many) out.series = out.labels = null
		if (!patch) checkChart(out)
	}
	if (kind === 'table') {
		if (!patch) Object.assign(out, tableData(input.columns, input.rows))
		take('total', () => input.total === true)
	}
	if (kind === 'svg') take('svg', () => {
		const svg = str(input.svg, 'svg', 300000, true)
		if (!/<svg[\s>]/i.test(svg)) throw bad('"svg" must contain an <svg> element')
		if (!/viewBox=/i.test(svg)) throw bad('The <svg> needs a viewBox, e.g. viewBox="0 0 800 450"')
		return svg
	})
	if (kind === 'stats') take('stats', () => {
		const raw = list(input.stats, 'stats', 8)
		if (!raw.length) throw bad('"stats" needs entries, e.g. [{"value":"€355","label":"One-off cost"}]')
		return raw.map(x => ({ value: str(x?.value, 'stats.value', 24, true), label: str(x?.label, 'stats.label', 80, true), note: str(x?.note, 'stats.note', 120) }))
	})
	if (kind === 'matrix') {
		take('axes', () => ({ x: str(input.axes?.x, 'axes.x', 40, true), y: str(input.axes?.y, 'axes.y', 40, true) }))
		take('items', () => {
			const raw = list(input.items, 'items', 24)
			if (!raw.length) throw bad('"items" needs entries, e.g. [{"label":"Passkey","x":80,"y":90}]')
			const pct = (v, n) => Math.min(100, Math.max(0, num(v, n)))
			return raw.map(i => ({ label: str(i?.label, 'items.label', 60, true), x: pct(i?.x, 'items.x'), y: pct(i?.y, 'items.y'), highlight: i.highlight === true }))
		})
	}
	if (kind === 'mindmap') take('root', () => {
		let n = 0
		const walk = (x, depth) => {
			if (typeof x === 'string') x = { text: x }
			if (++n > 80) throw bad('The mind map has too many branches (at most 80)')
			if (depth > 5) throw bad('The mind map is too deep (at most 5 levels)')
			return { text: str(x?.text, 'root.text', 120, true), children: list(x?.children, 'children', 20).map(c => walk(c, depth + 1)) }
		}
		const root = walk(input.root, 1)
		if (!root.children.length) throw bad('"root" needs "children", e.g. {"text":"Topic","children":["Branch",{"text":"Branch","children":["Twig"]}]}')
		return root
	})
	if (kind === 'steps') {
		take('steps', () => {
			const raw = list(input.steps, 'steps', 40)
			if (!raw.length) throw bad('"steps" needs entries, e.g. ["First this", {"text":"Then that","status":"doing"}]')
			return raw.map(s => {
				if (typeof s === 'string') s = { text: s }
				const status = s?.status || 'open'
				if (!STATUS.includes(status)) throw bad('"status" is one of: {list}', { list: STATUS.join(', ') })
				return { text: str(s?.text, 'steps.text', 400, true), status, ...(s.when ? { when: str(s.when, 'steps.when', 40) } : {}) }
			})
		})
	}
	if (has(input, 'wide')) out.wide = !!input.wide
	else if (!patch) out.wide = WIDE.has(kind) || (kind === 'text' && out.text.length > 500)
	return out
}

const labelOf = (c, board) => c.title || (c.text || '').replace(/[#*_`>\[\]]/g, '').split('\n')[0].slice(0, 80) || word(board, c.kind === 'image' ? 'image' : 'card')

function addCard(board, who, input, extra = {}) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('A card is a JSON object')
	const kind = ALIAS[input.kind] || input.kind || 'text'
	if (!KINDS.includes(kind)) throw bad('"kind" is one of: {list}', { list: KINDS.join(', ') })
	checkId(board, input.id)
	const fields = cardFields(kind, input, false)
	const targets = list(typeof input.to === 'string' ? [input.to] : input.to, 'to', 20).map(t => typeof t === 'string' ? { id: t } : t)
	for (const t of targets) getItem(board, str(t?.id, 'to.id', 40, true), 'card', 'Card')
	const created = []
	const free = who.browser && typeof input.x === 'number'
	const section = free ? null : findSection(board, who, input.section, created)
	const order = cardsOf(board).filter(c => c.section === (section?.id ?? null)).reduce((m, c) => Math.max(m, c.order), 0) + 1
	const card = insertItem(board, 'card', input.id, {
		kind, ...fields, ...extra, section: section?.id ?? null, order,
		x: free ? place(input.x, 'x') : null, y: free ? place(input.y, 'y') : null,
		by: who.name, share: who.share, ts: Date.now(), comments: [], votes: {},
	})
	created.push(card)
	for (const t of targets) created.push(insertItem(board, 'link', null, { from: card.id, to: t.id, label: str(t.label, 'to.label', 80), by: who.name, share: who.share }))
	record(board, who, { type: 'card', card: card.id, kind, title: labelOf(card, board), section: section?.title || '', text: kind === 'note' ? card.text : '' }, created)
	return card
}

function patchCard(board, who, id, input) {
	const card = getItem(board, id, 'card', 'Card')
	const before = card.steps
	const changed = []
	let content = false
	const fields = cardFields(card.kind, input, true)
	if (has(input, 'append')) fields.text = str((card.text || '') + input.append, 'text', 20000)
	if (card.kind === 'chart') checkChart({ ...card, ...fields })
	if (card.kind === 'table' && ['columns', 'rows', 'cells', 'addRows'].some(k => has(input, k))) Object.assign(fields, patchTable(card, input))
	for (const [k, v] of Object.entries(fields)) {
		if (JSON.stringify(card[k]) !== JSON.stringify(v)) {
			card[k] = v
			content = true
			if (k === 'options') card.decided = null
		}
	}
	let moved = false
	if (has(input, 'section')) {
		if (input.section === null) Object.assign(card, { section: null, x: place(input.x, 'x'), y: place(input.y, 'y') })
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
	if (ticked?.length) record(board, who, { type: 'check', card: id, title: labelOf(card, board), text: ticked.map(([, y]) => `${word(board, y.status)}: ${y.text}`).join('\n') }, changed)
	else if (content) record(board, who, { type: 'edit', card: id, title: labelOf(card, board) }, changed)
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
		// Gäste holen nur zurück, was sie selbst gelöscht haben.
		data.goneBy = who.share
		q.saveItem.run(JSON.stringify(data), 1, board.id, g)
	}
	if (type === 'link') silent(board, [], gone)
	else record(board, who, { type: 'delete', card: id, title: type === 'section' ? item.title : labelOf(item, board), what: type }, [], gone)
	return { removed: gone }
}

// ---------------------------------------------------------------- Zugang

const TRY_WINDOW = 10 * 60000
const tries = new Map()
let publicTries = [], allTries = [], joined = []

// Cloudflare setzt CF-Connecting-IP. Aus dem Heimnetz fehlt der Header.
const addressOf = req => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim()

// Gegen Raten: je Adresse, aus dem Internet und insgesamt. miss() zählt einen Fehlversuch.
function guard(req) {
	// Cloudflare setzt CF-Connecting-IP. Aus dem Heimnetz fehlt der Header.
	const outside = req.headers['cf-connecting-ip']
	const ip = addressOf(req)
	const now = Date.now()
	for (const [k, v] of tries) if (now - v.at(-1) > TRY_WINDOW) tries.delete(k)
	publicTries = publicTries.filter(t => now - t < 3600000)
	allTries = allTries.filter(t => now - t < 3600000)
	const recent = (tries.get(ip) || []).filter(t => now - t < TRY_WINDOW)
	if (recent.length >= 10) throw new Fail(429, 'Too many attempts. Wait ten minutes.')
	// Gegen Raten von vielen Adressen aus. Das Heimnetz bleibt davon unberührt.
	if (outside && publicTries.length >= 100) throw new Fail(429, 'Too many failed sign-ins from the internet right now. Try again in an hour or from the home network.')
	// Die Absenderadresse lässt sich im Heimnetz fälschen, deshalb zählt auch die Summe.
	if (allTries.length >= 300) throw new Fail(429, 'Too many failed sign-ins right now. Try again in an hour.')
	return {
		miss() {
			allTries.push(now)
			tries.set(ip, [...recent, now])
			if (outside) publicTries.push(now)
		},
		hit: () => tries.delete(ip),
	}
}

const me = u => ({ ...userOut(u), admin: !!u.admin })
const session = u => ({ 'Set-Cookie': cookie('db_session', userToken(u)) })
const saveUser = u => q.saveUser.run(u.name, u.hash, u.admin, u.key, u.blocked, u.id)
const atless = text => String(text ?? '').trim().replace(/^@/, '').toLowerCase()

function userOf(req) {
	const c = cookies(req).db_session
	if (!c) return null
	if (sessionToken && q.setting.get('legacyLogin')?.value === '1' && same(c, sessionToken)) {
		const admin = firstAdmin()
		return admin.blocked ? null : admin
	}
	const u = q.user.get(c.split('.')[0])
	return u && !u.blocked && same(c, userToken(u)) ? u : null
}

async function login(req, res, input) {
	const g = guard(req)
	const handle = atless(input.handle)
	// Ohne @Namen meldet sich wie vor den Konten das Admin-Konto an.
	const u = handle ? q.userByHandle.get(handle) : firstAdmin()
	const ok = await checkPassword(input.password ?? '', u?.hash)
	if (!u || !ok) {
		g.miss()
		throw new Fail(401, handle ? 'Name or password is wrong' : 'The password is wrong')
	}
	if (u.blocked) throw new Fail(403, 'This account is blocked.')
	g.hit()
	send(res, 200, { ok: true, user: me(u) }, session(u))
}

function newPassword(pw) {
	if (typeof pw !== 'string' || pw.length < 8) throw bad('The password needs at least 8 characters')
	if (pw.length > 200) throw bad('The password is too long (at most 200 characters)')
	return pw
}
function newHandle(text) {
	const handle = atless(text)
	if (!HANDLE.test(handle)) throw bad('The @name has 2 to 24 characters: lowercase a–z, digits and _')
	if (RESERVED.has(handle)) throw new Fail(409, '@{handle} is reserved. Pick another one.', { handle })
	if (q.userByHandle.get(handle)) throw new Fail(409, '@{handle} is already taken. Pick another one.', { handle })
	return handle
}
// Klammern und @ bleiben für Agents und Konten reserviert, damit niemand einen anderen nachahmt.
const personName = (text, fallback) => cleanName(String(text ?? '').replace(/[()@]/g, '')) || fallback

async function register(req, res, input) {
	const g = guard(req)
	const now = Date.now()
	joined = joined.filter(t => now - t < 3600000)
	if (joined.length >= 30) throw new Fail(429, 'Very many people are signing up right now. Try again in an hour.')
	const open = registration() === 'public'
	// Wer den ganzen Einladungslink einfügt, meint den Schlüssel darin.
	const code = open ? '' : str(input.invite, 'invite', 300).replace(/^.*[?&]einladung=/, '').replace(/[&#].*$/, '')
	const valid = () => {
		const x = code && q.invite.get(code)
		return !!x && !x.used && !over(x)
	}
	if (!open && !valid()) {
		g.miss()
		throw new Fail(403, code ? 'This registration key is not valid (anymore). Ask for a new one.' : 'Registration here needs a registration key.')
	}
	newHandle(input.handle)
	const hash = await hashPassword(newPassword(input.password))
	// Während des Rechnens kann jemand schneller gewesen sein.
	const handle = newHandle(input.handle)
	if (!open && !valid()) throw new Fail(403, 'This registration key was just used.')
	const u = { id: randomBytes(6).toString('hex'), handle, name: personName(input.name, handle), hash, admin: 0, key: newKey(), created: Date.now(), blocked: 0 }
	q.addUser.run(u.id, u.handle, u.name, u.hash, 0, u.key, u.created)
	noteLang(req, u)
	if (!open) q.useInvite.run(u.created, u.id, code)
	joined.push(now)
	g.hit()
	send(res, 201, { ok: true, user: me(u) }, session(u))
}

async function meApi(req, res, u, sub) {
	const m = req.method
	if (m === 'GET' && !sub) return send(res, 200, { ...me(u), link: workspaceLink(u), registration: registration() })
	if (m === 'POST' && sub === 'key') {
		u.key = newKey()
		saveUser(u)
		return send(res, 200, { ok: true, link: workspaceLink(u) })
	}
	if (m === 'PATCH' && !sub) {
		const input = await jsonBody(req, 4096)
		let hash = u.hash
		if (has(input, 'password')) {
			const g = guard(req)
			newPassword(input.password)
			if (!await checkPassword(input.current ?? '', u.hash)) {
				g.miss()
				throw new Fail(403, 'The current password is wrong')
			}
			hash = await hashPassword(input.password)
		}
		// Neu laden: Ein Admin kann das Konto inzwischen gesperrt haben.
		const fresh = q.user.get(u.id)
		if (fresh.blocked) throw new Fail(403, 'This account is blocked.')
		if (has(input, 'name')) fresh.name = personName(str(input.name, 'name', 30), fresh.handle)
		if (hash !== fresh.hash) {
			fresh.hash = hash
			// Der alte Cookie aus der Zeit vor den Konten hängt am alten Passwort.
			if (fresh.admin) q.saveSetting.run('legacyLogin', '0')
		}
		saveUser(fresh)
		return send(res, 200, { ok: true, user: me(fresh) }, session(fresh))
	}
	throw new Fail(404, 'This address does not exist')
}

const inviteOut = x => ({ code: x.code, note: x.note, created: x.created, expires: x.expires, used: x.used, user: x.user ? q.user.get(x.user)?.handle ?? null : null, ended: !x.used && over(x), link: `${BASE}/?einladung=${x.code}` })

async function adminApi(req, res, u, id, sub) {
	if (!u.admin) throw new Fail(403, 'Only an admin may do that')
	const m = req.method
	if (m === 'GET' && !id) return send(res, 200, {
		registration: registration(),
		// Bewusst ohne Zahl der Bretter und ohne letzte Anmeldung: Wer wann was tut, geht den Admin nichts an.
		users: q.users.all().map(x => ({ ...me(x), blocked: !!x.blocked })),
		invites: q.invites.all().map(inviteOut),
	})
	const input = m === 'DELETE' ? {} : await jsonBody(req, 4096)
	if (m === 'PATCH' && !id) {
		if (!['private', 'public'].includes(input.registration)) throw bad('"registration" is private (key required) or public (anyone)')
		q.saveSetting.run('registration', input.registration)
		return send(res, 200, { ok: true, registration: registration() })
	}
	if (id === 'invites' && m === 'POST' && !sub) {
		if (q.invites.all().filter(x => !x.used && !over(x)).length >= 100) throw bad('More than 100 open keys are not possible. Delete old ones first.')
		const x = { code: randomBytes(9).toString('base64url'), note: personName(str(input.note, 'note', 60), ''), by: u.id, created: Date.now(), expires: until(has(input, 'days') ? input.days : 30), used: null, user: null }
		q.addInvite.run(x.code, x.note, x.by, x.created, x.expires)
		return send(res, 201, inviteOut(x))
	}
	if (id === 'invites' && m === 'DELETE' && sub) {
		if (!q.dropInvite.run(sub).changes) throw new Fail(404, 'This open key does not exist')
		return send(res, 200, { ok: true })
	}
	if (id === 'users' && m === 'PATCH' && sub) {
		const x = q.user.get(sub)
		if (!x) throw new Fail(404, 'This account does not exist')
		if (x.id === u.id) throw bad('You cannot block or demote your own account here')
		if (has(input, 'blocked')) x.blocked = input.blocked ? 1 : 0
		if (has(input, 'admin')) x.admin = input.admin ? 1 : 0
		saveUser(x)
		if (x.blocked) cutUser(x.id)
		push('*', { type: 'boards' })
		return send(res, 200, { ok: true })
	}
	throw new Fail(404, 'This address does not exist')
}

function keyFrom(req, url) {
	const auth = req.headers.authorization || ''
	return auth.startsWith('Bearer ') ? auth.slice(7).trim() : url.searchParams.get('k') || ''
}

function agentName(req, url, host, taken = []) {
	let name = url.searchParams.get('as') || req.headers['x-agent'] || ''
	if (!url.searchParams.get('as')) {
		// curl schickt Umlaute als UTF-8, fetch als Latin-1.
		const utf8 = Buffer.from(String(name), 'latin1').toString('utf8')
		if (!utf8.includes('�')) name = utf8
	}
	name = cleanName(String(name).replace(/@/g, '')) || 'Agent'
	// Wer den Platzhalter aus der Anleitung nicht ersetzt hat, heißt einfach Agent.
	if (/^(YOUR|DEIN)-NAME$/i.test(name)) name = 'Agent'
	// Niemand mit Agent-Link darf sich als der Mensch ausgeben, auch nicht als ein Gast.
	return name in {} || [host, ...taken].some(x => x.toLowerCase() === name.toLowerCase()) ? `${name} (Agent)` : name
}

const over = x => x.expires !== null && x.expires <= Date.now()
// Was jeder mit der Adresse darf: '' (nichts), view, talk oder work. Bis 1.3 stand dort nur 0 oder 1.
const pubRole = b => b?.deleted ? '' : b?.public === 1 || b?.public === '1' ? 'view' : ROLES.includes(b?.public) ? b.public : ''
const pubOut = b => pubRole(b) || false
const blocked = id => !!id && !!q.user.get(id)?.blocked
function guest(x, name, human, host) {
	if (over(x)) throw Object.assign(new Fail(401, 'This access has expired. Ask {host} for a new link.', { host }), { ended: true })
	if (blocked(x.user)) throw Object.assign(new Fail(401, 'This account is blocked.'), { ended: true })
	return { name, human, owner: false, browser: human, role: x.role, share: x.id, key: x.key, expires: x.expires, host, ...(x.user ? { user: x.user } : {}), ...(x.open ? { open: true } : {}) }
}
// Ob ein laufender Abruf noch gelten darf, nachdem Zeit vergangen ist.
const stillIn = (board, who) => !blocked(who.user) && !blocked(board.owner) && (!who.role || (who.public ? !!pubRole(q.board.get(board.id)) : q.shares.all(board.id).some(x => x.id === who.share && !over(x) && x.role === who.role && (!x.open || !!pubRole(q.board.get(board.id))))))

// Offene Verbindungen sofort kappen. Wer noch darf, verbindet sich von selbst neu.
function cut(board, test) {
	for (const res of streams.get(board.id) || []) if (test(res.who)) res.end()
	for (const w of [...(waiters.get(board.id) || [])]) if (test(w.who)) w.done([])
}
// Gesperrtes Konto: seine eigenen Verbindungen und alles auf seinen Brettern.
function cutUser(id) {
	for (const [channel, set] of streams) {
		const theirs = q.board.get(channel)?.owner === id
		for (const res of [...set]) if (theirs || res.who?.user === id) res.end()
	}
	for (const [channel, set] of waiters) {
		const theirs = q.board.get(channel)?.owner === id
		for (const w of [...set]) if (theirs || w.who?.user === id) w.done([])
	}
}

const DAY = 86400000
const until = days => {
	if (days === null || days === undefined) return null
	if (![1, 7, 30].includes(days)) throw bad('"days" is 1, 7, 30 or null (no limit)')
	return Date.now() + days * DAY
}
const roleOf = role => {
	if (!ROLES.includes(role)) throw bad('"role" is one of: {list}', { list: ROLES.join(', ') })
	return role
}
function shareOut(x) {
	const u = x.user && q.user.get(x.user)
	// Konten melden sich selbst an und brauchen keinen Link.
	return { id: x.id, name: x.name, role: x.role, created: x.created, expires: x.expires, seen: x.seen, ended: over(x), ...(x.open ? { open: true } : {}), ...(u ? { user: { handle: u.handle, name: u.name, blocked: !!u.blocked } } : { link: shareLink(x) }) }
}

// Zugänge verwaltet nur, wem das Brett gehört.
async function sharesApi(req, res, board, who, id, input) {
	ownerOnly(who)
	const all = q.shares.all(board.id), m = req.method
	if (m === 'GET' && !id) return send(res, 200, { shares: all.map(shareOut) })
	if (m === 'POST' && !id) {
		const taken = n => nameTaken(board, who.host, all, n)
		if (all.filter(x => !x.open).length >= 50) throw bad('More than 50 accesses are not possible. Delete old ones first.')
		let name, user = null
		if (has(input, 'user')) {
			const u = q.user.get(str(input.user, 'user', 40, true))
			if (!u || u.blocked) throw new Fail(404, 'This account does not exist')
			if (u.id === board.owner) throw bad('The board is already yours')
			if (all.some(x => x.user === u.id)) throw new Fail(409, '@{handle} is already invited. Change the rights in the list.', { handle: u.handle })
			// Heißt schon jemand so, steht der @Name auf dem Brett.
			name = [u.name, `@${u.handle}`].find(n => !taken(n))
			if (!name) throw new Fail(409, '@{handle} cannot be given a unique name here.', { handle: u.handle })
			user = u.id
		} else {
			name = personName(str(input.name, 'name', 30, true), '')
			if (!name || name in {}) throw bad('This name is not possible')
			if (taken(name)) throw new Fail(409, '"{name}" already exists here. Pick another name.', { name })
		}
		const x = { id: randomBytes(6).toString('hex'), board: board.id, key: newKey(), name, role: roleOf(input.role), created: Date.now(), expires: until(input.days), seen: null, user }
		q.addShare.run(x.id, x.board, x.key, x.name, x.role, x.created, x.expires, x.user, 0)
		if (user) push('*', { type: 'boards' })
		return send(res, 201, shareOut(x))
	}
	const x = all.find(x => x.id === id)
	if (!x) throw new Fail(404, 'This access does not exist (anymore)')
	if (m === 'PATCH') {
		if (has(input, 'role')) x.role = roleOf(input.role)
		if (has(input, 'days')) x.expires = until(input.days)
		q.saveShare.run(x.role, x.expires, x.id)
		cut(board, w => w.share === x.id)
		if (x.user) push('*', { type: 'boards' })
		return send(res, 200, shareOut(x))
	}
	if (m === 'DELETE') {
		q.dropShare.run(x.id)
		cut(board, w => w.share === x.id)
		if (x.user) push('*', { type: 'boards' })
		return send(res, 200, { ok: true })
	}
	throw new Fail(404, 'This address does not exist')
}

// Wer sich selbst einen Namen gibt, darf auch keinen nehmen, unter dem früher ein Mensch hier geschrieben hat.
const nameTaken = (board, host, all, n, strict = false) => {
	const is = a => b => a.toLowerCase() === b.toLowerCase()
	return [host, 'Gast', 'Guest', 'Agent', 'Besuch', 'Visitor'].some(is(n)) || all.some(x => is(n)(x.name)) || Object.entries(board.actors).some(([k, a]) => (strict || !a.human) && is(n)(k))
}

// Mitmachen auf einem öffentlichen Brett: Wer sich einen Namen gibt, bekommt einen eigenen Gast-Zugang mit den öffentlichen Rechten.
// Der Besitzer sieht ihn in der Liste und kann ihn ändern oder sperren. Gegen Fluten: je Adresse und je Brett begrenzt.
const joins = new Map()
function join(req, res, board, who, input) {
	const role = pubRole(board)
	if (!who.public || role === 'view' || !role) throw new Fail(403, 'Only {host} may do that. Suggest it on the board and wait for the answer.', { host: who.host })
	const now = Date.now(), ip = addressOf(req)
	for (const [k, v] of joins) if (now - v.at(-1) > 3600000) joins.delete(k)
	const mine = (joins.get(ip) || []).filter(t => now - t < 3600000), here = (joins.get(board.id) || []).filter(t => now - t < 3600000)
	if (mine.length >= 10 || here.length >= 60) throw new Fail(429, 'Very many people are joining right now. Try again in an hour.')
	const all = q.shares.all(board.id)
	if (all.filter(x => x.open).length >= 300) throw new Fail(429, 'This board already has a great many participants. Ask {host}.', { host: who.host })
	const u = userOf(req)
	let name, user = null
	if (u && !u.blocked) {
		name = [u.name, `@${u.handle}`].find(n => !nameTaken(board, who.host, all, n, true))
		if (!name) throw new Fail(409, '@{handle} cannot be given a unique name here.', { handle: u.handle })
		user = u.id
	} else {
		name = personName(str(input.name, 'name', 30, true), '')
		if (!name || name in {}) throw bad('This name is not possible')
		if (nameTaken(board, who.host, all, name, true)) throw new Fail(409, '"{name}" already exists here. Pick another name.', { name })
	}
	const x = { id: randomBytes(6).toString('hex'), board: board.id, key: newKey(), name, role, created: now, expires: null, seen: now, user, open: 1 }
	q.addShare.run(x.id, x.board, x.key, x.name, x.role, x.created, x.expires, x.user, 1)
	joins.set(ip, [...mine, now]); joins.set(board.id, [...here, now])
	if (user) push('*', { type: 'boards' })
	push(board.id, { type: 'shares' })
	return send(res, 201, { ok: true, name, role, link: shareLink(x) }, user ? {} : { 'Set-Cookie': cookie(`db_${board.id}`, shareCookie(x)) })
}

function accessBoard(req, url, board) {
	const owner = ownerOf(board), host = owner.name
	if (owner.blocked) throw new Fail(403, 'This board is blocked.')
	const key = keyFrom(req, url), shares = q.shares.all(board.id).filter(x => !x.open || pubRole(board))
	if (key) {
		const x = shares.find(x => same(key, x.key))
		if (x) return guest(x, `${agentName(req, url, host)} (${x.name})`, false, host)
		if (!same(key, board.key) && !same(key, owner.key)) throw new Fail(401, 'The key in the link is not valid (anymore). Ask for a new link.')
		// Auch frühere Namen von Menschen auf diesem Brett bleiben ihnen vorbehalten, etwa nach einer Umbenennung.
		const people = Object.entries(board.actors).filter(([, a]) => a.human).map(([n]) => n)
		return { name: agentName(req, url, host, [...shares.map(x => x.name), ...people]), human: false, owner: false, browser: false, host }
	}
	const u = userOf(req)
	if (u && u.id === owner.id) return { name: host, human: true, owner: true, browser: true, user: u.id, host }
	const mine = u && shares.find(x => x.user === u.id)
	if (mine) return guest(mine, mine.name, true, host)
	const c = cookies(req)[`db_${board.id}`]
	const x = c && shares.find(x => same(c, shareCookie(x)))
	if (x) return guest(x, x.name, true, host)
	if (c && same(c, boardCookie(board))) return { name: word(board, 'guest'), human: true, owner: false, browser: true, host }
	// Öffentlich: nur zuschauen. Zählt als Mensch, damit fremde Agents nicht als Anwesende auf dem Brett auftauchen.
	if (pubRole(board)) return { name: word(board, 'visitor'), human: true, owner: false, browser: false, role: 'view', public: true, host }
	if (c) throw Object.assign(new Fail(401, 'This access no longer works. Ask {host} for a new link.', { host }), { ended: true })
	if (u) throw new Fail(403, 'This board is not shared with you. Ask the person who owns it.')
	throw new Fail(401, 'Not signed in. Agents need the link with ?k=…')
}

const ownerOnly = who => {
	if (!who.owner) throw new Fail(403, 'Only {host} may do that. Suggest it on the board and wait for the answer.', { host: who.host })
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
	return `<!doctype html><html data-theme="${dark ? 'dark' : 'light'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${map}<style>${KIT}</style><body>${html}`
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
	const note = agentUrl ? `AI agents: fetch this address with curl to get the instructions and the content as text: ${agentUrl}` : 'This page needs JavaScript.'
	const html = files.get('/index.html').toString('utf8').replaceAll('%V%', VERSION).replace('<!--alternate-->', hint).replace('<!--agent-->', note)
	// Auch öffentliche Bretter sind zum Teilen gedacht, nicht für Suchmaschinen.
	res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'X-Robots-Tag': 'noindex, nofollow', ...headers })
	res.end(html)
}

// Browser verlangen text/html, curl und Abruf-Werkzeuge von Agents nicht (oder zusätzlich text/markdown).
const wantsPage = (req, url) => {
	const accept = req.headers.accept || ''
	return url.searchParams.get('format') !== 'md' && accept.includes('text/html') && !accept.includes('text/markdown')
}

function stream(req, res, channel, hello, who = { owner: true }) {
	res.who = who
	res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
	res.write(`retry: 1500\ndata: ${JSON.stringify({ ...hello, now: Date.now() })}\n\n`)
	const set = bucket(streams, channel, () => new Set())
	set.add(res)
	const beat = setInterval(() => lapsed(who) ? res.end() : res.writableEnded || res.write(': \n\n'), 20000)
	req.on('close', () => {
		clearInterval(beat)
		set.delete(res)
	})
}

function wait(req, res, url, board, who) {
	const given = url.searchParams.get('since')
	const since = given === null ? q.maxSeq.get(board.id).seq : Number(given)
	if (!Number.isFinite(since)) throw bad('"since" is the number "seq" from the last response')
	const seconds = Math.min(90, Math.max(0, Number(url.searchParams.get('timeout') ?? 55) || 0))
	const onlyHuman = url.searchParams.get('only') === 'human'
	const fresh = () => q.eventsSince.all(board.id, since).map(parseEvent).filter(e => e.by !== who.name && (!onlyHuman || e.human))
	// Wer nur zuschaut, taucht auf dem Brett nicht auf.
	const present = (...a) => who.role !== 'view' && showPresent(...a)
	const answer = events => !stillIn(board, who) ? send(res, 401, { error: say(req, 'This access was changed or ended.') }) : send(res, 200, {
		seq: Math.max(since, events.at(-1)?.seq ?? 0),
		events: events.map(e => ({ ...e, ts: new Date(e.ts).toISOString() })),
		...(events.length ? {} : { hint: openOf(cardsOf(board), who.name).length ? 'Nothing new yet. Wait again with the same seq.'
			: `Nothing new yet, and none of your questions is open. If you need something from ${who.host}, post a "question" or "options" card. If you are finished, sign off with POST /done. Otherwise wait again with the same seq.` }),
	})
	const first = fresh()
	const read = events => present(board, who.name, { doing: 'read', heard: events.some(e => e.human) })
	if (first.length && !who.human) read(first)
	if (first.length || !seconds) return answer(first)
	const set = bucket(waiters, board.id, () => new Set())
	const listening = () => [...set].filter(w => w.name === who.name).length
	let over = false
	const w = { who, name: who.name, onlyHuman, done: events => finish(events) }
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

// Gäste: höchstens 120 Änderungen in der Minute, 40 offene Verbindungen und 300 MB Bilder auf einem Brett.
const paces = new Map()
function throttle(share) {
	const now = Date.now()
	for (const [k, v] of paces) if (now - v.at > 60000) paces.delete(k)
	const p = bucket(paces, share, () => ({ at: now, n: 0 }))
	if (++p.n > 120) throw new Fail(429, 'That was a great many changes at once. Wait a minute.')
}
function crowd(board, who) {
	if (who.public && [...(streams.get(board.id) || []), ...(waiters.get(board.id) || [])].filter(x => x.who.public).length >= 200) throw new Fail(429, 'This public board has too many visitors right now. Try again later.')
	if (who.share && [...(streams.get(board.id) || []), ...(waiters.get(board.id) || [])].filter(x => x.who.share === who.share).length >= 40) throw new Fail(429, 'Too many connections are open over this link.')
}
function saveImage(board, data, who) {
	const type = sniff(data)
	if (!type) throw bad('That is not a PNG, JPEG, WebP or GIF')
	const file = `${createHash('sha256').update(data).digest('hex').slice(0, 24)}.${IMAGE_TYPES[type]}`
	fs.mkdirSync(path.join(DATA, 'files', board.id), { recursive: true })
	const dir = path.join(DATA, 'files', board.id)
	if (who.role && fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, data.length) > 300 * 1024 * 1024) throw new Fail(413, 'This board already holds a great many images. Ask {host}.', { host: who.host })
	fs.writeFileSync(path.join(dir, file), data)
	const size = measure(data, type)
	return { file, ...(size ? { w: size[0], h: size[1] } : {}) }
}

async function pictureOf(input) {
	if (input?.data) return { data: Buffer.from(str(input.data, 'data', 1400000).replace(/^data:[^,]*,/, ''), 'base64') }
	if (!input?.url) throw bad('An image needs "url" (direct address of the image file) or "data" (Base64). Files go through /images.')
	const { data } = await fetchImage(str(input.url, 'url', 2000))
	return { data, more: { source: new URL(input.url).hostname.replace(/^www\./, '') } }
}

async function boardApi(req, res, url, board, parts) {
	let who = accessBoard(req, url, board)
	if (who.owner && who.user && req.method === 'GET' && !parts[0]) noteLang(req, q.user.get(who.user))
	const m = req.method
	const [what, id, sub] = parts
	const actor = () => actorOf(board, who)
	if (who.share) q.seeShare.run(Date.now(), who.share)
	const check = () => {
		if (what === 'shares') ownerOnly(who)
		const no = refuse(who, who.host, m, parts, {
			item: (type, id) => getItem(board, id, type, { card: 'Card', section: 'Section', link: 'Arrow' }[type]),
			others: section => cardsOf(board).some(c => c.section === section && c.share !== who.share),
		})
		if (no) throw new Fail(403, ...no)
	}
	// Nach jedem Warten gilt das Brett von vorhin nicht mehr: Schlüssel, Rechte und Inhalt können sich geändert haben.
	// Wer mit dem alten Stand weiterarbeitet, schreibt ihn zurück, samt altem Schlüssel.
	const again = () => {
		board = loadBoard(board.id)
		who = accessBoard(req, url, board)
		check()
	}
	if (m === 'POST' && what === 'join' && !id) return join(req, res, board, who, parseJson(await body(req, 4096)))
	check()
	if (m === 'GET' && what === 'shares' && !id) return sharesApi(req, res, board, who)

	if (m === 'GET') {
		if (!what) return send(res, 200, snapshot(board, who))
		if (what === 'text') return send(res, 200, boardAsText(snapshot(board, who), who.host, boardLang(board)))
		if (what === 'stream' || what === 'wait') crowd(board, who)
		if (what === 'stream') return stream(req, res, board.id, { type: 'hello', version: VERSION, ...snapshot(board, who) }, who)
		if (what === 'wait') {
			if (!who.human && who.role !== 'view') actor()
			return wait(req, res, url, board, who)
		}
		if (what === 'cards' && id && !sub) return send(res, 200, getItem(board, id, 'card', 'Card'))
		if (what === 'cards' && sub === 'frame') {
			const card = getItem(board, id, 'card', 'Card')
			if (card.kind !== 'mock') throw new Fail(404, 'This card has no preview')
			res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': MOCK_CSP })
			return res.end(frameHtml(card.html, url.searchParams.get('theme') === 'dark'))
		}
		// Ton für den Film: ?card=ID, ?think=Agent oder ?sample=1, sonst die Einleitung.
		if (what === 'voice') {
			if (who.public || who.open) throw new Fail(403, 'The voice is not available on public boards')
			const p = url.searchParams, voice = p.get('voice') || VOICES[0]?.id
			if (!VOICES.some(v => v.id === voice)) throw new Fail(404, 'This voice does not exist')
			const text = p.has('card') ? narrate(getItem(board, p.get('card'), 'card', 'Card'))
				: p.has('think') ? liveOf(board).get(p.get('think'))?.thought || ''
				: p.has('sample') ? `Hallo, ich bin ${VOICES.find(v => v.id === voice).name}. So klinge ich, wenn ich dir dein Brett erzähle.` : intro(board)
			if (!text) return send(res, 200, { text: '' })
			const { audio, seconds } = await speak(text, voice).catch(e => { throw new Fail(503, 'The voice cannot be reached right now ({error})', { error: e.message }) })
			return send(res, 200, { text, seconds, audio: audio.toString('base64') })
		}
		if (what === 'files' && /^[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(id || '')) {
			const file = path.join(DATA, 'files', board.id, id)
			if (!fs.existsSync(file)) throw new Fail(404, 'Image not found')
			res.writeHead(200, { 'Content-Type': Object.keys(IMAGE_TYPES).find(t => id.endsWith(IMAGE_TYPES[t])), 'Cache-Control': 'private, max-age=31536000, immutable' })
			return fs.createReadStream(file).pipe(res)
		}
		throw new Fail(404, 'This address does not exist')
	}

	if (!['POST', 'PATCH', 'DELETE'].includes(m)) throw new Fail(405, 'That does not work here')
	if (who.role) throttle(who.share)
	const upload = m === 'POST' && what === 'images'
	const plain = m === 'POST' && what === 'cards' && !id && /^text\/markdown/.test(req.headers['content-type'] || '')
	const data = m === 'DELETE' ? Buffer.alloc(0) : await body(req, upload ? 12 * 1024 * 1024 : plain ? 100000 : 1536 * 1024)
	again()

	if (upload) {
		const p = Object.fromEntries(url.searchParams)
		const file = saveImage(board, data, who)
		actor()
		const at = p.x !== undefined ? { x: Number(p.x), y: Number(p.y) } : {}
		const card = addCard(board, who, { kind: 'image', title: p.title, text: p.text, section: p.section, id: p.id, ...(p.wide ? { wide: p.wide !== 'false' } : {}), ...at }, file)
		return send(res, 201, { ok: true, id: card.id, seq: q.maxSeq.get(board.id).seq })
	}

	// Markdown direkt als Karte: spart dem Agent das JSON-Escaping.
	if (plain) {
		const p = Object.fromEntries(url.searchParams)
		const text = data.toString('utf8')
		actor()
		const card = addCard(board, who, { kind: p.kind === 'note' ? 'note' : p.kind === 'question' ? 'question' : 'text', title: p.title, section: p.section, id: p.id, text })
		return send(res, 201, { ok: true, id: card.id, seq: q.maxSeq.get(board.id).seq })
	}

	// Laut denken, Nachrichten und Abmelden gehen auch als reiner Text. Gedanken stecken voller Anführungszeichen,
	// Apostrophe und Zeilenumbrüche, an denen JSON in einem Shell-Befehl zerbricht.
	const prose = m === 'POST' && ((!id && ['status', 'think', 'say', 'done'].includes(what)) || (what === 'cards' && id && sub === 'comments'))
	const raw = data.toString('utf8')
	const input = prose && (/^text\//.test(req.headers['content-type'] || '') || !/^\s*\{/.test(raw)) ? { text: raw.trim(), card: url.searchParams.get('card') || undefined } : parseJson(data)
	if (what === 'shares' && !sub) return sharesApi(req, res, board, who, id, input)
	const ok = (extra = {}, status = 200) => send(res, status, { ok: true, ...extra, seq: q.maxSeq.get(board.id).seq })

	if (m === 'PATCH' && !what) {
		ownerOnly(who)
		if (has(input, 'title')) board.title = str(input.title, 'title', 120, true)
		if (has(input, 'goal')) board.goal = str(input.goal, 'goal', 4000)
		if (has(input, 'public')) {
			const v = input.public === true ? 'view' : input.public
			if (v !== false && !ROLES.includes(v)) throw bad('"public" is false, view, talk or work')
			const was = pubRole(board)
			board.public = v || 0
			q.setPublic.run(board.public, board.id)
			// Wer sich selbst dazugeholt hat, bekommt immer die öffentlichen Rechte.
			if (v && v !== was) q.setOpenRoles.run(v, board.id)
			if (v !== was) { cut(board, w => w.open); push(board.id, { type: 'shares' }) }
			push(board.id, { type: 'board', board: { id: board.id, title: board.title, goal: board.goal, public: pubOut(board) } })
			push('*', { type: 'boards' })
			if (!v) cut(board, w => w.public)
			if (!has(input, 'title') && !has(input, 'goal')) return ok({ public: pubOut(board) })
		}
		actor()
		record(board, who, { type: 'board', title: board.title, text: board.goal })
		push(board.id, { type: 'board', board: { id: board.id, title: board.title, goal: board.goal, public: pubOut(board) } })
		return ok()
	}
	if (m === 'DELETE' && !what) {
		ownerOnly(who)
		board.deleted = 1
		saveBoard(board)
		push('*', { type: 'boards' })
		cut(board, w => w.public || w.open)
		return ok()
	}
	if (m === 'POST' && what === 'key') {
		ownerOnly(who)
		board.key = newKey()
		saveBoard(board)
		cut(board, w => !w.owner && !w.role)
		return ok({ link: linkOf(board) })
	}

	actor()

	// Statuszeile am Stift. /think ist der alte Name und bleibt für Agents mit älterer Anleitung.
	if (m === 'POST' && (what === 'status' || what === 'think')) {
		// Zu lange Gedanken werden gekürzt statt abgelehnt: Ein Fehler hier bringt manche Agents ganz aus dem Tritt.
		const full = [...str(input.text, 'text', 100000, true).replace(/\s+/g, ' ')]
		const text = full.length > THINK ? `${full.slice(0, THINK - 1).join('').trimEnd()}…` : full.join('')
		const card = input.card ? getItem(board, input.card, 'card', 'Card').id : undefined
		record(board, who, { type: 'think', text, ...(card ? { card } : {}) })
		return ok(full.length > THINK ? { hint: `Cut to ${THINK} characters. /status is one short line about what you are doing now. Put results and explanations on the board as a card (kind "text").` } : {})
	}
	if (m === 'POST' && what === 'say') {
		record(board, who, { type: 'say', text: str(input.text, 'text', 4000, true) })
		return ok(who.human || openOf(cardsOf(board), who.name).length ? {} : { hint: `Was that your final word? Then sign off with POST /done, otherwise ${who.host} does not know you are finished.` })
	}
	if (m === 'POST' && what === 'done') {
		if (who.human) throw new Fail(403, 'Only agents can sign off')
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
		if (!who.human) throw new Fail(403, 'Restoring only works in the browser')
		const changed = [], there = id => id && q.item.get(board.id, id)?.deleted === 0
		for (const r of list(input.ids, 'ids', 1000)) {
			const row = q.item.get(board.id, String(r))
			if (!row?.deleted) continue
			const { goneBy, ...item } = parseItem(row)
			if (who.role && goneBy !== who.share) continue
			// Was dazugehörte, kann inzwischen weg sein: Karten ziehen dann um, Pfeile ins Leere bleiben weg.
			if (item.type === 'link' && !(there(item.from) && there(item.to))) continue
			if (item.type === 'card' && item.section && !there(item.section)) item.section = findSection(board, who, '', changed).id
			changed.push(storeItem(board, item))
		}
		if (changed.length) record(board, who, { type: 'restore', title: labelOf(changed[0], board) }, changed)
		return ok()
	}

	if (what === 'cards') {
		if (m === 'POST' && !id) {
			const many = Array.isArray(input)
			const raw = many ? list(input, 'cards', 40) : [input]
			const made = [], pictures = new Map()
			// Erst alle Bilder holen, denn das dauert. Danach geht es ohne Warten weiter.
			for (const one of raw) if ((ALIAS[one?.kind] || one?.kind) === 'image') pictures.set(one, await pictureOf(one).catch(e => e))
			if (pictures.size) again()
			for (const one of raw) {
				try {
					const picture = pictures.get(one)
					if (picture instanceof Error) throw picture
					made.push(addCard(board, who, one, picture ? { ...saveImage(board, picture.data, who), ...picture.more } : {}).id)
				} catch (e) {
					if (many && made.length) throw new Fail(e.status || 500, 'Card {n}: {error}. Already created: {made}', { n: made.length + 1, error: e, made: made.join(', ') })
					throw e
				}
			}
			return ok(many ? { ids: made } : { id: made[0] }, 201)
		}
		if (m === 'PATCH' && !sub) return ok({ id: patchCard(board, who, id, input).id })
		if (m === 'DELETE' && !sub) return ok(removeItem(board, who, id, 'card', 'Card'))
		if (m === 'POST' && sub) {
			const card = getItem(board, id, 'card', 'Card')
			const event = { card: id, title: labelOf(card, board) }
			if (sub === 'comments') {
				const text = str(input.text, 'text', 4000, true)
				card.comments.push({ by: who.name, ts: Date.now(), text })
				if (card.kind === 'question' && who.human && !who.role) card.answered = true
				Object.assign(event, { type: 'comment', text })
			} else if (sub === 'vote') {
				const v = Number(input.value)
				if (![1, 0, -1].includes(v)) throw bad('"value" is 1 (for), -1 (against) or 0 (withdraw)')
				if (v) card.votes[who.name] = v
				else delete card.votes[who.name]
				Object.assign(event, { type: 'vote', value: v })
			} else if (sub === 'decide') {
				ownerOnly(who)
				if (card.kind !== 'options') throw bad('Deciding only works on cards with options')
				if (input.option !== null && !(Number.isInteger(input.option) && card.options[input.option])) throw bad('This option does not exist')
				card.decided = input.option
				Object.assign(event, { type: 'decide', option: input.option, text: input.option === null ? '' : card.options[input.option].title })
			} else if (sub === 'broken') {
				// Der Browser meldet ein Diagramm, das sich nicht zeichnen lässt, damit der Agent es merkt.
				if (!who.human) throw new Fail(403, 'Only the browser reports that')
				if (card.brokenRev === card.rev) return ok()
				card.brokenRev = card.rev + 1
				Object.assign(event, { type: 'broken', text: str(input.text, 'text', 1000) })
			} else throw new Fail(404, 'This address does not exist')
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
		const s = getItem(board, id, 'section', 'Section')
		if (m === 'DELETE') return ok(removeItem(board, who, id, 'section', 'Section'))
		if (m === 'PATCH') {
			let content = false
			if (has(input, 'title')) content = (s.title = str(input.title, 'title', 120, true), true)
			if (has(input, 'text')) content = (s.text = str(input.text, 'text', 1000), true)
			if (has(input, 'x')) Object.assign(s, { x: input.x === null ? null : place(input.x, 'x'), y: input.x === null ? null : place(input.y, 'y') })
			storeItem(board, s)
			if (content) record(board, who, { type: 'edit', card: id, title: s.title }, [s])
			else silent(board, [s])
			return ok()
		}
	}

	if (what === 'links') {
		if (m === 'POST' && !id) {
			const from = getItem(board, str(input.from, 'from', 40, true), 'card', 'Card')
			const to = getItem(board, str(input.to, 'to', 40, true), 'card', 'Card')
			if (from.id === to.id) throw bad('A card cannot point to itself')
			const l = insertItem(board, 'link', null, { from: from.id, to: to.id, label: str(input.label, 'label', 80), by: who.name, share: who.share })
			record(board, who, { type: 'link', card: from.id, to: to.id, title: `${labelOf(from, board)} → ${labelOf(to, board)}`, text: l.label }, [l])
			return ok({ id: l.id }, 201)
		}
		const l = getItem(board, id, 'link', 'Arrow')
		if (m === 'PATCH') {
			l.label = str(input.label, 'label', 80)
			storeItem(board, l)
			silent(board, [l])
			return ok()
		}
		if (m === 'DELETE') return ok(removeItem(board, who, id, 'link', 'Arrow'))
	}
	throw new Fail(404, 'This address does not exist')
}

async function handle(req, res) {
	let url, parts
	try {
		url = new URL(`http://x${req.url}`)
		parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
	} catch {
		throw new Fail(400, 'This address cannot be read')
	}
	res.setHeader('Referrer-Policy', 'no-referrer')
	res.setHeader('X-Content-Type-Options', 'nosniff')
	res.setHeader('X-Robots-Tag', 'noindex, nofollow')
	// Das Brett braucht weder Kamera, Mikrofon noch Standort, also darf auch kein Entwurf danach fragen.
	res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()')
	if (BASE.startsWith('https')) res.setHeader('Strict-Transport-Security', 'max-age=31536000')

	const origin = req.headers.origin
	if (origin && req.method !== 'GET' && !(URL.canParse(origin) && new URL(origin).host === req.headers.host)) throw new Fail(403, 'Foreign origin')

	if (parts[0] === 'api') {
		const [, what, id, ...rest] = parts
		if (what === 'health') {
			if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, 'GET only')
			return send(res, 200, { ok: true })
		}
		if (what === 'login' && req.method === 'POST') return login(req, res, await jsonBody(req, 4096))
		if (what === 'logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('db_session', '', 0) })
		if (what === 'register' && req.method === 'POST') return register(req, res, await jsonBody(req, 4096))
		if (what === 'instance' && req.method === 'GET') return send(res, 200, { registration: registration() })
		if (what === 'b' && id) return boardApi(req, res, url, loadBoard(id), rest)

		// Agents mit dem Link für alle Bretter handeln für das Konto, dem der Schlüssel gehört.
		const key = keyFrom(req, url)
		const byKey = key ? q.users.all().find(u => !u.blocked && same(key, u.key)) : null
		const user = byKey || userOf(req)
		if (!user) throw new Fail(401, key ? 'The key in the link is not valid (anymore). Ask for a new link.' : 'Not signed in')
		const own = id => {
			const b = loadBoard(id)
			if (b.owner !== user.id) throw new Fail(404, 'This board does not exist (anymore)')
			return b
		}
		if (what === 'boards' && req.method === 'GET' && !id) {
			const boards = q.boards.all(user.id).map(b => ({ ...summary(b), ...(byKey ? { link: linkOf(b) } : {}) }))
			if (byKey) return send(res, 200, { boards })
			noteLang(req, user)
			const shared = sharedWith(user).map(b => ({ ...summary(b), role: b.role, host: userOut(ownerOf(b)) }))
			return send(res, 200, { boards, shared, link: workspaceLink(user), me: me(user) })
		}
		if (what === 'boards' && req.method === 'POST' && !id) {
			const b = createBoard(await jsonBody(req), user)
			return send(res, 201, { ok: true, id: b.id, link: linkOf(b) })
		}
		if (what === 'search' && req.method === 'GET') return send(res, 200, { hits: search(str(url.searchParams.get('q') || '', 'q', 200), user) })
		if (what === 'boards' && req.method === 'POST' && rest[0] === 'copy') {
			const b = copyBoard(own(id), user)
			return send(res, 201, { ok: true, id: b.id, link: linkOf(b) })
		}
		if (byKey) throw new Fail(404, 'This address does not exist')
		if (what === 'me') return meApi(req, res, user, id)
		if (what === 'admin') return adminApi(req, res, user, id, rest[0])
		if (what === 'users' && req.method === 'GET' && !id) {
			const text = atless(str(url.searchParams.get('q') || '', 'q', 40))
			if (!text) return send(res, 200, { users: [] })
			const like = text.replace(/[!%_]/g, '!$&')
			return send(res, 200, { users: q.findUsers.all(user.id, `${like}%`, `%${like}%`, `${like}%`).map(userOut) })
		}
		if (what === 'boards' && req.method === 'GET' && id === 'stream') return stream(req, res, '*', { type: 'hello', version: VERSION }, { user: user.id })
		if (what === 'boards' && req.method === 'POST' && id === 'key') return meApi(req, res, user, 'key')
		if (what === 'boards' && req.method === 'POST' && rest[0] === 'restore') {
			const row = q.board.get(id)
			if (!row || row.owner !== user.id) throw new Fail(404, 'This board does not exist')
			saveBoard({ ...row, actors: JSON.parse(row.actors), deleted: 0 })
			push('*', { type: 'boards' })
			return send(res, 200, { ok: true })
		}
		throw new Fail(404, 'This address does not exist')
	}

	if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, 'GET only')

	if (parts[0] === 'b' && parts.length === 2) {
		const asPage = wantsPage(req, url)
		if (asPage) {
			const row = q.board.get(parts[1])
			const key = url.searchParams.get('k')
			const x = row && !row.deleted && key && q.shares.all(row.id).find(x => same(key, x.key) && (!x.open || pubRole(row)))
			const mine = row && userOf(req)?.id === row.owner
			if (x) return page(res, mine ? {} : { 'Set-Cookie': cookie(`db_${row.id}`, shareCookie(x)) }, `${BASE}/b/${row.id}?k=${encodeURIComponent(key)}&amp;format=md`)
			if (row && !row.deleted && key && (same(key, row.key) || same(key, ownerOf(row).key))) {
				const headers = mine ? {} : { 'Set-Cookie': cookie(`db_${row.id}`, boardCookie(row)) }
				return page(res, headers, `${BASE}/b/${row.id}?k=${encodeURIComponent(key)}&amp;format=md`)
			}
			if (row && pubRole(row)) return page(res, {}, `${BASE}/b/${row.id}?format=md`)
			return page(res)
		}
		const board = loadBoard(parts[1])
		const who = accessBoard(req, url, board)
		if (who.share) q.seeShare.run(Date.now(), who.share)
		return send(res, 200, agentGuide({ base: BASE, join: who.public && pubRole(board) !== 'view' ? pubRole(board) : '', key: who.public ? '' : keyFrom(req, url) || who.key || board.key, role: who.role, owner: who.host, state: snapshot(board, who), ui: boardLang(board) }))
	}
	if (url.pathname === '/alle' && !wantsPage(req, url)) {
		const key = keyFrom(req, url)
		const u = key && q.users.all().find(u => !u.blocked && same(key, u.key))
		if (!u) throw new Fail(401, 'The key in the link is not valid (anymore). Ask for a new link.')
		return send(res, 200, workspaceGuide({ base: BASE, key: u.key, owner: u.name, boards: q.boards.all(u.id).map(b => ({ ...summary(b), link: linkOf(b) })), ui: u.lang }))
	}
	if (url.pathname === '/' || url.pathname === '/alle') return page(res)
	const file = url.pathname !== '/index.html' && files.get(url.pathname)
	if (!file) throw new Fail(404, 'Not found')
	const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && zipped.get(url.pathname)
	res.writeHead(200, { 'Content-Type': TYPES[path.extname(url.pathname)] || 'application/octet-stream', ...(gz ? { 'Content-Encoding': 'gzip' } : {}), ...(/^\/(vendor|fonts)\//.test(url.pathname) ? { 'Access-Control-Allow-Origin': '*' } : {}), Vary: 'Accept-Encoding', 'Cache-Control': url.searchParams.has('v') || /\/(vendor|fonts)\//.test(url.pathname) ? 'public, max-age=31536000, immutable' : 'no-cache' })
	res.end(gz || file)
}

const server = http.createServer((req, res) => {
	handle(req, res).catch(e => {
		if (!e.status) console.error(req.method, req.url.split('?')[0], e)
		// Was Agents falsch schicken, steht im Log, damit man sieht, woran sie scheitern. Ohne Schlüssel und Inhalt.
		else if ([400, 413].includes(e.status) && req.url.startsWith('/api/b/')) console.log(`${e.status} ${req.method} ${req.url.split('?')[0]} ${String(req.headers['x-agent'] || '').slice(0, 30)}: ${e.message.slice(0, 160)}`)
		if (res.headersSent) return res.end()
		send(res, e.status || 500, { error: e.status ? say(req, e) : say(req, 'Internal error'), ...(e.ended ? { ended: true } : {}) })
	})
})
server.requestTimeout = 120000
// Umlaute direkt in der Adresse lehnt schon der HTTP-Parser ab. Agents brauchen dann einen Hinweis statt einer leeren Antwort.
server.on('clientError', (e, socket) => {
	if (!socket.writable || e.code === 'ECONNRESET') return socket.destroy()
	const text = JSON.stringify({ error: 'Request cannot be read. Encode non-ASCII characters and spaces in the address, e.g. ü as %C3%BC.' })
	socket.end(`HTTP/1.1 400 Bad Request\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`)
})
server.listen(PORT, '0.0.0.0', () => console.log(`Bierdeckel läuft auf ${BASE}`))
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => {
	server.closeAllConnections()
	db.close()
	process.exit(0)
})
