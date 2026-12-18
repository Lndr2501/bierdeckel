import { h, icon, iconButton, api, ago, attempt, copy, dialog, toast, penStyle, mark, stateOf, isBusy, isHere, syncClock, themeButton } from './util.js'
import { openSearch, onSearchKey } from './search.js'

const app = document.getElementById('app')
const match = location.pathname.match(/^\/b\/([a-f0-9]+)$/)

const params = new URLSearchParams(location.search)
const hadKey = params.has('k')
// Einladung zum Registrieren: ?einladung=SCHLÜSSEL
let invited = params.get('einladung')
// Schlüssel sofort aus der Adresszeile nehmen; der Zugang steckt jetzt im Cookie.
if (hadKey || invited !== null) history.replaceState(null, '', location.pathname)

const lonely = (title, text, action) => h('main.lonely', {}, h('h1', {}, title), h('p', {}, text), action)
const home = () => h('a.btn', { href: '/' }, 'Zu allen Brettern')
start()

async function start() {
	try {
		if (match) {
			await api(`/api/b/${match[1]}`)
			const { openBoard } = await import('./board.js')
			openBoard(match[1], app)
		} else if (invited !== null) {
			const code = invited
			invited = null
			register(code)
		} else await overview()
	} catch (e) {
		if (e.status === 401 && match && (e.ended || hadKey)) app.replaceChildren(lonely('Dieser Link gilt nicht mehr', e.ended ? e.message : 'Bitte um einen neuen Link.', h('button.text-btn', { type: 'button', onclick: login }, 'Ich habe ein Konto')))
		else if (e.status === 401) login()
		else if (e.status === 403 && match) app.replaceChildren(lonely('Kein Zugang', e.message, home()))
		else app.replaceChildren(lonely(e.status === 404 ? 'Dieses Brett gibt es nicht mehr' : 'Der Bierdeckel ist nicht erreichbar', e.message, home()))
	}
}

// Der @Name wird klein geschrieben, wie ihn auch der Server speichert.
const handleInput = (id, more = {}) => h('input', { id, required: true, maxlength: 25, autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: false, placeholder: '@name', ...more })
const atless = v => v.trim().replace(/^@/, '').toLowerCase()

function entry(title, fields, button, onsubmit, below) {
	const note = h('p.error', { role: 'alert' })
	const form = h('form.login', {
		onsubmit: async e => {
			e.preventDefault()
			try {
				await onsubmit()
			} catch (err) {
				note.textContent = err instanceof TypeError ? 'Keine Verbindung zum Server' : err.message
			}
		},
	}, h('img', { src: '/icon.svg', width: 48, height: 48, alt: '' }), h('h1', {}, title), fields, note, h('button.btn.primary', {}, button), below)
	app.replaceChildren(h('main.lonely', {}, form))
	form.querySelector('input')?.focus()
}

async function login() {
	const inst = await api('/api/instance').catch(() => ({}))
	const handle = handleInput('handle')
	const field = h('input', { type: 'password', id: 'pw', name: 'password', autocomplete: 'current-password', required: true })
	entry('Bierdeckel', [h('label', { for: 'handle' }, '@Name'), handle, h('label', { for: 'pw' }, 'Passwort'), field], 'Anmelden', async () => {
		try {
			await api('/api/login', 'POST', { handle: atless(handle.value), password: field.value })
		} catch (e) {
			field.select()
			throw e
		}
		app.replaceChildren()
		start()
	}, h('button.text-btn', { type: 'button', onclick: () => register('') }, inst.registration === 'public' ? 'Neu hier? Konto anlegen' : 'Ich habe einen Registrierungsschlüssel'))
}

async function register(code) {
	const inst = await api('/api/instance').catch(() => ({}))
	const open = inst.registration === 'public'
	const key = h('input.mono', { id: 'reg-key', value: code, required: true, autocomplete: 'off', spellcheck: false })
	const handle = handleInput('reg-handle', { placeholder: '@maxmuster', autocomplete: 'off' })
	const name = h('input', { id: 'reg-name', maxlength: 30, autocomplete: 'name', placeholder: 'Max Muster' })
	const pw = h('input', { id: 'reg-pw', type: 'password', minlength: 12, maxlength: 200, required: true, autocomplete: 'new-password' })
	entry('Konto anlegen', [
		open ? null : [h('label', { for: 'reg-key' }, 'Registrierungsschlüssel'), key, h('p.hint', {}, 'Bekommst du von der Person, die diesen Bierdeckel betreibt.')],
		h('label', { for: 'reg-handle' }, '@Name'), handle, h('p.hint', {}, 'Damit finden dich andere. 2 bis 24 Zeichen aus a bis z, 0 bis 9 und _. Bleibt fest.'),
		h('label', { for: 'reg-name' }, 'Name'), name, h('p.hint', {}, 'So stehst du auf den Brettern. Darf leer bleiben.'),
		h('label', { for: 'reg-pw' }, 'Passwort'), pw, h('p.hint', {}, 'Mindestens 12 Zeichen.'),
	], 'Konto anlegen', async () => {
		const out = await api('/api/register', 'POST', { invite: open ? '' : key.value.trim(), handle: atless(handle.value), name: name.value, password: pw.value })
		app.replaceChildren()
		await start()
		toast(`Willkommen, @${out.user.handle}`)
	}, h('button.text-btn', { type: 'button', onclick: login }, 'Ich habe schon ein Konto'))
	// Steht der Schlüssel schon da, geht es mit dem Namen weiter.
	if (code) handle.focus()
}

async function overview() {
	let data = await api('/api/boards')
	const grid = h('div.tiles'), sharedGrid = h('div.tiles')
	const sharedHead = h('h2.shelf', {}, 'Mit dir geteilt')
	// Nur beim ersten Mal hereinschweben, danach still aktualisieren.
	let first = true
	const fill = (el, boards, shared) => {
		el.replaceChildren(...boards.map((b, i) => tile(b, i, shared)))
		el.classList.toggle('few', boards.length < 3)
		if (!first) for (const t of el.children) t.style.animation = 'none'
	}
	const draw = () => {
		fill(grid, data.boards, false)
		if (!data.boards.length) grid.append(h('p.empty', {}, data.shared.length ? 'Noch kein eigenes Brett.' : 'Noch kein Brett. Leg eins an und gib den Link deinem Agent.'))
		fill(sharedGrid, data.shared, true)
		sharedHead.hidden = sharedGrid.hidden = !data.shared.length
		first = false
		states = stateLine()
	}
	// Zustände ändern sich auch ohne Ereignis, z. B. wenn ein Agent verstummt.
	let states = ''
	const stateLine = () => JSON.stringify([...data.boards, ...data.shared].map(b => b.agents.map(a => stateOf(a, a.asks)).filter(x => isHere(x.key))))
	setInterval(() => { if (stateLine() !== states) draw() }, 5000)
	const who = h('span', {}, `@${data.me.handle}`)
	app.replaceChildren(
		h('header.top', {}, h('a.brand', { href: '/' }, h('img', { src: '/icon.svg', width: 28, height: 28, alt: '' }), 'Bierdeckel'), h('span.grow'), iconButton('search', 'Suchen (Strg K)', () => openSearch()), themeButton(),
			data.me.admin ? iconButton('users', 'Verwaltung: Konten und Registrierung', () => adminPanel(data.me)) : null,
			h('button.btn', { type: 'button', title: 'Dein Konto und der Link für alle Bretter', onclick: () => account(data, who) }, icon('user'), who),
			h('button.btn.primary', { type: 'button', onclick: newBoard }, icon('plus'), h('span', {}, 'Neues Brett'))),
		h('main.overview', {}, grid, sharedHead, sharedGrid))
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

function tile(b, i, shared) {
	const lanes = [0, 1, 2].map(l => b.map.filter(s => s.lane === l)).filter(l => l.length)
	const here = b.agents.map(a => ({ ...a, state: stateOf(a, a.asks) })).filter(a => isHere(a.state.key))
	return h('article.tile', { style: { '--i': i } },
		h('a.tile-link', { href: `/b/${b.id}`, 'aria-label': b.title }),
		h('div.mini', { 'aria-hidden': 'true', style: { '--lanes': Math.max(2, lanes.length) } }, lanes.length ? lanes.map(l => h('div.mini-lane', {}, l.map(s => h('div.mini-section', {}, s.cards.map(c => miniCard(b, c)))))) : h('span', {}, b.cards ? '' : 'Noch leer')),
		h('div.tile-text', {},
			h('h2', {}, b.title),
			h('p.tile-meta', {}, shared ? `von @${b.host.handle} · ${ROLE_NAMES[b.role]} · ` : '', b.cards === 1 ? '1 Karte' : `${b.cards} Karten`, ' · ', ago(b.updated)),
			h('div.tile-foot', {},
				b.open && !shared ? h('span.asks', {}, b.open === 1 ? '1 Frage wartet auf dich' : `${b.open} Fragen warten auf dich`) : null,
				here.map(a => h('span.agent', { style: penStyle(a.color) }, mark(a.color, isBusy(a.state.key)), `${a.name} ${a.state.text}`)))),
		shared ? null : h('div.tile-more', {}, iconButton('copy', `„${b.title}“ kopieren`, () => attempt(async () => {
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

const ROLE_NAMES = { view: 'Ansehen', talk: 'Mitreden', work: 'Mitarbeiten' }

function account(data, who) {
	const u = data.me
	const name = h('input', { id: 'acc-name', value: u.name, maxlength: 30, required: true, autocomplete: 'name' })
	const field = h('input.mono', { readonly: true, value: data.link, 'aria-label': 'Link für alle Bretter', onfocus: e => e.target.select() })
	const current = h('input', { id: 'acc-current', type: 'password', required: true, autocomplete: 'current-password' })
	const next = h('input', { id: 'acc-next', type: 'password', required: true, minlength: 12, maxlength: 200, autocomplete: 'new-password' })
	const d = dialog(`@${u.handle}`,
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					const out = await api('/api/me', 'PATCH', { name: name.value })
					data.me = { ...data.me, ...out.user }
					name.value = out.user.name
					toast('Name gespeichert')
				})
			},
		}, h('label', { for: 'acc-name' }, 'Name'), h('p.hint', {}, 'So stehst du auf den Brettern. Alte Karten behalten den alten Namen.'),
		h('div.copy-row', {}, name, h('button.btn', {}, 'Speichern'))),
		h('h3', {}, 'Link für alle Bretter'),
		h('p', {}, 'Damit sieht ein Agent alle deine Bretter und kann selbst neue anlegen. Geteilte Bretter sieht er nicht.'),
		h('div.copy-row', {}, field, h('button.btn.primary', { type: 'button', onclick: async () => { await copy(field.value); toast('Link kopiert') } }, icon('copy'), 'Kopieren')),
		h('button.text-btn', {
			type: 'button',
			onclick: () => attempt(async () => {
				data.link = field.value = (await api('/api/me/key', 'POST')).link
				toast('Neuer Link. Der alte geht nicht mehr.')
			}),
		}, 'Neuen Link erzeugen, der alte gilt dann nicht mehr'),
		h('h3', {}, 'Passwort ändern'),
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					await api('/api/me', 'PATCH', { current: current.value, password: next.value })
					current.value = next.value = ''
					toast('Passwort geändert. Andere Geräte sind jetzt abgemeldet.')
				})
			},
		}, h('label', { for: 'acc-current' }, 'Bisheriges Passwort'), current, h('label', { for: 'acc-next' }, 'Neues Passwort'), h('p.hint', {}, 'Mindestens 12 Zeichen.'), next,
		h('footer', {}, h('button.btn', {}, icon('key-round'), 'Passwort ändern'))),
		h('footer.end', {}, h('button.btn', { type: 'button', onclick: () => attempt(async () => { await api('/api/logout', 'POST'); location.reload() }) }, icon('log-out'), 'Abmelden')))
	d.classList.add('share', 'account')
	d.addEventListener('close', () => { who.textContent = `@${data.me.handle}` })
}

const until = ts => new Date(ts).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })

async function adminPanel(me) {
	let a = await attempt(() => api('/api/admin'))
	if (!a) return
	const body = h('div')
	const d = dialog('Verwaltung', body)
	d.classList.add('share', 'account')
	const note = h('input', { id: 'inv-note', maxlength: 60, autocomplete: 'off', placeholder: 'Für wen? Zum Beispiel: Max' })
	const reload = async () => {
		const next = await attempt(() => api('/api/admin'))
		if (next) { a = next; draw() }
	}
	const mode = h('div.picks', { role: 'radiogroup', 'aria-label': 'Registrierung' }, [['private', 'Privat'], ['public', 'Öffentlich']].map(([v, label]) => h('label', {}, h('input', {
		type: 'radio', name: 'registration', value: v, checked: a.registration === v,
		onchange: () => attempt(async () => {
			await api('/api/admin', 'PATCH', { registration: v })
			toast(v === 'public' ? 'Jetzt kann sich jeder registrieren' : 'Registrieren geht jetzt nur mit Schlüssel')
			reload()
		}),
	}), h('span', {}, label))))
	const modeHint = h('p.hint')
	const invites = h('ul.guests'), users = h('ul.guests')
	function draw() {
		modeHint.textContent = a.registration === 'public' ? 'Jeder mit der Adresse kann sich ein Konto anlegen.' : 'Neue Konten gehen nur mit einem Registrierungsschlüssel von dir.'
		// Offene Schlüssel zuerst, von den benutzten nur die letzten.
		const open = a.invites.filter(x => !x.used && !x.ended), done = a.invites.filter(x => x.used || x.ended).slice(0, 5)
		invites.hidden = !open.length && !done.length
		invites.replaceChildren(...[...open, ...done].map(x => h(`li${open.includes(x) ? '' : '.ended'}`, {},
			h('div.guest-name', {}, h('b', {}, x.note || 'Ohne Notiz'), h('small', {}, x.used ? `benutzt von @${x.user ?? '?'} ${ago(x.used)}` : x.ended ? 'abgelaufen' : x.expires ? `gilt bis ${until(x.expires)}` : 'gilt unbegrenzt')),
			open.includes(x) && iconButton('copy', 'Einladungslink kopieren', async () => { await copy(x.link); toast('Einladungslink kopiert') }),
			open.includes(x) && iconButton('trash-2', 'Schlüssel löschen', () => attempt(async () => { await api(`/api/admin/invites/${encodeURIComponent(x.code)}`, 'DELETE'); toast('Schlüssel gelöscht') }).then(reload)))))
		users.replaceChildren(...a.users.map(x => h(`li${x.blocked ? '.ended' : ''}`, {},
			h('div.guest-name', {}, h('b', {}, `@${x.handle}`), h('small', {}, [x.name, x.admin ? 'Admin' : '', x.blocked ? 'gesperrt' : ''].filter(Boolean).join(' · '))),
			x.id !== me.id && h('button.btn.small', {
				type: 'button',
				onclick: () => attempt(async () => {
					await api(`/api/admin/users/${x.id}`, 'PATCH', { blocked: !x.blocked })
					toast(x.blocked ? `@${x.handle} ist wieder frei` : `@${x.handle} ist gesperrt`)
				}).then(reload),
			}, x.blocked ? 'Entsperren' : 'Sperren'))))
	}
	body.append(
		h('h3', {}, 'Registrierung'), mode, modeHint,
		h('h3', {}, 'Registrierungsschlüssel'),
		h('p', {}, 'Jeder Schlüssel gilt für ein Konto und 30 Tage. Du schickst der Person den Link.'),
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					const x = await api('/api/admin/invites', 'POST', { note: note.value })
					await copy(x.link)
					toast('Einladungslink kopiert')
					note.value = ''
					reload()
				})
			},
		}, h('label', { for: 'inv-note' }, 'Notiz'), h('div.copy-row', {}, note, h('button.btn.primary', {}, icon('user-plus'), 'Erzeugen und kopieren'))),
		invites,
		h('h3', {}, 'Konten'), users)
	draw()
}
