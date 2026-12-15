import { h, icon, iconButton, api, ago, attempt, copy, dialog, toast, penStyle, mark, stateOf, isBusy, isHere, syncClock, themeButton } from './util.js'
import { openSearch, onSearchKey } from './search.js'

const app = document.getElementById('app')
const match = location.pathname.match(/^\/b\/([a-f0-9]+)$/)

// Schlüssel sofort aus der Adresszeile nehmen; der Zugang steckt jetzt im Cookie.
if (new URLSearchParams(location.search).has('k')) history.replaceState(null, '', location.pathname)

start()

async function start() {
	try {
		if (match) {
			await api(`/api/b/${match[1]}`)
			const { openBoard } = await import('./board.js')
			openBoard(match[1], app)
		} else await overview()
	} catch (e) {
		if (e.status === 401) login()
		else app.replaceChildren(h('main.lonely', {}, h('h1', {}, e.status === 404 ? 'Dieses Brett gibt es nicht mehr' : 'Der Bierdeckel ist nicht erreichbar'), h('p', {}, e.message), h('a.btn', { href: '/' }, 'Zu allen Brettern')))
	}
}

function login() {
	const field = h('input', { type: 'password', id: 'pw', name: 'password', autocomplete: 'current-password', required: true, autofocus: true })
	const note = h('p.error', { role: 'alert' })
	const form = h('form.login', {
		onsubmit: async e => {
			e.preventDefault()
			try {
				await api('/api/login', 'POST', { password: field.value })
				app.replaceChildren()
				start()
			} catch (err) {
				note.textContent = err.message
				field.select()
			}
		},
	}, h('img', { src: '/icon.svg', width: 48, height: 48, alt: '' }), h('h1', {}, 'Bierdeckel'), h('label', { for: 'pw' }, 'Passwort'), field, note, h('button.btn.primary', {}, 'Anmelden'))
	app.replaceChildren(h('main.lonely', {}, form))
	field.focus()
}

async function overview() {
	let data = await api('/api/boards')
	const grid = h('div.tiles')
	// Nur beim ersten Mal hereinschweben, danach still aktualisieren.
	let first = true
	const draw = () => { grid.replaceChildren(...data.boards.map(tile), data.boards.length ? '' : h('p.empty', {}, 'Noch kein Brett. Leg eins an und gib den Link deinem Agent.'))
		grid.classList.toggle('few', data.boards.length < 3)
		if (!first) for (const t of grid.children) t.style.animation = 'none'
		first = false
		states = stateLine()
	}
	// Zustände ändern sich auch ohne Ereignis, z. B. wenn ein Agent verstummt.
	let states = ''
	const stateLine = () => JSON.stringify(data.boards.map(b => b.agents.map(a => stateOf(a, a.asks)).filter(x => isHere(x.key))))
	setInterval(() => { if (stateLine() !== states) draw() }, 5000)
	app.replaceChildren(
		h('header.top', {}, h('a.brand', { href: '/' }, h('img', { src: '/icon.svg', width: 28, height: 28, alt: '' }), 'Bierdeckel'), h('span.grow'), iconButton('search', 'Suchen (Strg K)', () => openSearch()), themeButton(),
			h('button.btn', { type: 'button', onclick: () => workspaceLink(data) }, icon('link'), h('span', {}, 'Link für alle Bretter')),
			h('button.btn.primary', { type: 'button', onclick: newBoard }, icon('plus'), h('span', {}, 'Neues Brett'))),
		h('main.overview', {}, grid))
	draw()
	onSearchKey(() => openSearch())

	let timer
	const refresh = () => {
		clearTimeout(timer)
		timer = setTimeout(async () => {
			const next = await api('/api/boards').catch(() => null)
			if (next && JSON.stringify(next) !== JSON.stringify(data)) { data = next; draw() }
		}, 300)
	}
	let opened = false
	const live = new EventSource('/api/boards/stream')
	live.onmessage = e => {
		const m = JSON.parse(e.data)
		syncClock(m.now)
		if (m.type === 'boards' || opened) refresh()
		opened = true
	}
	setInterval(refresh, 60000)
}

// Kleines Zeichen je Kartenart, damit man ein Brett schon von außen wiedererkennt.
const line = (w, y, o = 0.3) => `<rect x="8" y="${y}" width="${w}" height="3" rx="1.5" fill="var(--ink)" opacity="${o}"/>`
const GLYPH = {
	text: line(34, 7, 0.7) + line(44, 14) + line(26, 20),
	note: line(40, 8, 0.6) + line(26, 15, 0.6),
	question: `<rect x="8" y="8" width="40" height="3" rx="1.5" fill="var(--on-ink)"/><rect x="8" y="15" width="24" height="3" rx="1.5" fill="var(--on-ink)" opacity=".5"/>`,
	options: '<rect x="8" y="7" width="48" height="26" rx="5" fill="currentColor"/><rect x="62" y="7" width="50" height="26" rx="5" fill="var(--raised)"/>',
	diagram: '<path d="M38 20h12M70 20h12" stroke="var(--ink-3)" stroke-width="2"/><rect x="14" y="13" width="24" height="14" rx="4" fill="var(--ink)"/><rect x="53" y="13" width="14" height="14" rx="3" fill="var(--t4)" transform="rotate(45 60 20)"/><rect x="82" y="13" width="24" height="14" rx="4" fill="currentColor"/>',
	chart: '<path d="M16 34V22M32 34V14M48 34V24M64 34V10M80 34V18M96 34V7" stroke="currentColor" stroke-width="8"/>',
	steps: '<circle cx="11" cy="8" r="3" fill="var(--ink)"/><circle cx="11" cy="17" r="3" fill="currentColor"/>' + '<rect x="18" y="6.5" width="32" height="3" rx="1.5" fill="var(--ink)" opacity=".3"/><rect x="18" y="15.5" width="24" height="3" rx="1.5" fill="var(--ink)" opacity=".3"/>',
	mock: '<rect x="30" y="6" width="60" height="28" rx="5" fill="var(--raised)"/><rect x="36" y="12" width="26" height="4" rx="2" fill="currentColor"/><rect x="36" y="20" width="46" height="3" rx="1.5" fill="var(--ink)" opacity=".25"/>',
	svg: '<circle cx="46" cy="20" r="10" fill="currentColor"/><rect x="62" y="10" width="20" height="20" rx="4" fill="var(--t1)"/>',
	mindmap: '<path d="M60 20C40 20 40 10 24 10M60 20C40 20 40 30 24 30M60 20C80 20 80 10 96 10M60 20C80 20 80 30 96 30" fill="none" stroke="currentColor" stroke-width="2.5"/><rect x="48" y="14" width="24" height="12" rx="6" fill="var(--ink)"/>',
	matrix: '<path d="M60 4v32M14 20h92" stroke="var(--line-strong)"/><circle cx="84" cy="11" r="5" fill="currentColor"/><circle cx="38" cy="14" r="3" fill="var(--ink-3)"/><circle cx="50" cy="29" r="3" fill="var(--ink-3)"/>',
	stats: '<rect x="10" y="10" width="26" height="12" rx="3" fill="var(--ink)"/><rect x="47" y="10" width="26" height="12" rx="3" fill="currentColor"/><rect x="84" y="10" width="26" height="12" rx="3" fill="var(--ink)"/>' + [10, 47, 84].map(x => `<rect x="${x}" y="27" width="20" height="3" rx="1.5" fill="var(--ink)" opacity=".3"/>`).join(''),
}
function miniCard(b, c) {
	const el = h(`i.mini-card.kind-${c.kind}${c.wide ? '.wide' : ''}`, { style: penStyle(c.color) })
	if (c.file) el.append(h('img', { src: `/api/b/${b.id}/files/${c.file}`, alt: '', loading: 'lazy' }))
	else el.innerHTML = `<svg viewBox="0 0 ${c.wide ? 120 : 58} ${c.wide ? 40 : 24}" preserveAspectRatio="${c.wide ? 'xMidYMid' : 'xMinYMid'} meet">${GLYPH[c.kind] || ''}</svg>`
	return el
}

function tile(b, i) {
	const lanes = [0, 1, 2].map(l => b.map.filter(s => s.lane === l)).filter(l => l.length)
	const here = b.agents.map(a => ({ ...a, state: stateOf(a, a.asks) })).filter(a => isHere(a.state.key))
	return h('article.tile', { style: { '--i': i } },
		h('a.tile-link', { href: `/b/${b.id}`, 'aria-label': b.title }),
		h('div.mini', { 'aria-hidden': 'true', style: { '--lanes': Math.max(2, lanes.length) } }, lanes.length ? lanes.map(l => h('div.mini-lane', {}, l.map(s => h('div.mini-section', {}, s.cards.map(c => miniCard(b, c)))))) : h('span', {}, b.cards ? '' : 'Noch leer')),
		h('div.tile-text', {},
			h('h2', {}, b.title),
			h('p.tile-meta', {}, b.cards === 1 ? '1 Karte' : `${b.cards} Karten`, ' · ', ago(b.updated)),
			h('div.tile-foot', {},
				b.open ? h('span.asks', {}, b.open === 1 ? '1 Frage wartet auf dich' : `${b.open} Fragen warten auf dich`) : null,
				here.map(a => h('span.agent', { style: penStyle(a.color) }, mark(a.color, isBusy(a.state.key)), `${a.name} ${a.state.text}`)))),
		h('div.tile-more', {}, iconButton('copy', `„${b.title}“ kopieren`, () => attempt(async () => {
			await api(`/api/boards/${b.id}/copy`, 'POST')
			toast(`„${b.title}“ kopiert`)
		})), iconButton('trash-2', `„${b.title}“ löschen`, () => attempt(async () => {
			await api(`/api/b/${b.id}`, 'DELETE')
			toast(`„${b.title}“ gelöscht`, { label: 'Rückgängig', run: () => attempt(() => api(`/api/boards/${b.id}/restore`, 'POST')) })
		}))))
}

function newBoard() {
	const title = h('input', { id: 'nb-title', required: true, maxlength: 120, placeholder: 'Zum Beispiel: Balkon neu machen', autocomplete: 'off' })
	const goal = h('textarea', { id: 'nb-goal', rows: 4, maxlength: 4000, placeholder: 'Was soll am Ende klar sein? Was weißt du schon?' })
	const d = dialog('Neues Brett', h('form', {
		onsubmit: e => {
			e.preventDefault()
			attempt(async () => {
				const b = await api('/api/boards', 'POST', { title: title.value, goal: goal.value })
				location.href = `/b/${b.id}`
			})
		},
	}, h('label', { for: 'nb-title' }, 'Titel'), title, h('label', { for: 'nb-goal' }, 'Worum geht es?'), h('p.hint', {}, 'Das liest dein Agent als Auftrag. Darf leer bleiben.'), goal,
	h('footer', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, 'Abbrechen'), h('button.btn.primary', {}, 'Anlegen'))))
	title.focus()
}

function workspaceLink(data) {
	const field = h('input.mono', { readonly: true, value: data.link, 'aria-label': 'Link', onfocus: e => e.target.select() })
	dialog('Link für alle Bretter',
		h('p', {}, 'Damit sieht ein Agent alle Bretter und kann selbst neue anlegen. Praktisch, wenn du ihm den Link nur einmal geben willst.'),
		h('div.copy-row', {}, field, h('button.btn.primary', { type: 'button', onclick: async () => { await copy(field.value); toast('Link kopiert') } }, icon('copy'), 'Kopieren')),
		h('footer', {}, h('button.btn', {
			type: 'button',
			onclick: () => attempt(async () => {
				data.link = field.value = (await api('/api/boards/key', 'POST')).link
				toast('Neuer Link. Der alte geht nicht mehr.')
			}),
		}, icon('refresh-cw'), 'Neuen Link erzeugen'), h('button.btn', { type: 'button', onclick: () => attempt(async () => { await api('/api/logout', 'POST'); location.reload() }) }, icon('log-out'), 'Abmelden')))
}
