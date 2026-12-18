import { h, icon, iconButton, api, ago, attempt, copy, dialog, toast, penStyle, mark, stateOf, isBusy, isHere, syncClock, themeButton } from './util.js'
import { openSearch, onSearchKey } from './search.js'
import { t, plural, LOCALE, lang, langChoice, setLang } from './i18n.js'

const app = document.getElementById('app')
const match = location.pathname.match(/^\/b\/([a-f0-9]+)$/)

const params = new URLSearchParams(location.search)
const hadKey = params.has('k')
// Einladung zum Registrieren: ?einladung=SCHLÜSSEL
let invited = params.get('einladung')
// Schlüssel sofort aus der Adresszeile nehmen; der Zugang steckt jetzt im Cookie.
if (hadKey || invited !== null) history.replaceState(null, '', location.pathname)

const lonely = (title, text, action) => h('main.lonely', {}, h('h1', {}, title), h('p', {}, text), action)
const home = () => h('a.btn', { href: '/' }, t('Zu allen Brettern'))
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
		if (e.status === 401 && match && (e.ended || hadKey)) app.replaceChildren(lonely(t('Dieser Link gilt nicht mehr'), e.ended ? e.message : t('Bitte um einen neuen Link.'), h('button.text-btn', { type: 'button', onclick: login }, t('Ich habe ein Konto'))))
		else if (e.status === 401) login()
		else if (e.status === 403 && match) app.replaceChildren(lonely(t('Kein Zugang'), e.message, home()))
		else app.replaceChildren(lonely(e.status === 404 ? t('Dieses Brett gibt es nicht mehr') : t('Der Bierdeckel ist nicht erreichbar'), e.message, home()))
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
				note.textContent = err instanceof TypeError ? t('Keine Verbindung zum Server') : err.message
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
	entry('Bierdeckel', [h('label', { for: 'handle' }, '@Name'), handle, h('label', { for: 'pw' }, t('Passwort')), field], t('Anmelden'), async () => {
		try {
			await api('/api/login', 'POST', { handle: atless(handle.value), password: field.value })
		} catch (e) {
			field.select()
			throw e
		}
		app.replaceChildren()
		start()
	}, h('button.text-btn', { type: 'button', onclick: () => register('') }, inst.registration === 'public' ? t('Neu hier? Konto anlegen') : t('Ich habe einen Registrierungsschlüssel')))
}

async function register(code) {
	const inst = await api('/api/instance').catch(() => ({}))
	const open = inst.registration === 'public'
	const key = h('input.mono', { id: 'reg-key', value: code, required: true, autocomplete: 'off', spellcheck: false })
	const handle = handleInput('reg-handle', { placeholder: t('@maxmuster'), autocomplete: 'off' })
	const name = h('input', { id: 'reg-name', maxlength: 30, autocomplete: 'name', placeholder: t('Max Muster') })
	const pw = h('input', { id: 'reg-pw', type: 'password', minlength: 8, maxlength: 200, required: true, autocomplete: 'new-password' })
	entry(t('Konto anlegen'), [
		open ? null : [h('label', { for: 'reg-key' }, t('Registrierungsschlüssel')), key, h('p.hint', {}, t('Bekommst du von der Person, die diesen Bierdeckel betreibt.'))],
		h('label', { for: 'reg-handle' }, '@Name'), handle, h('p.hint', {}, t('Damit finden dich andere. 2 bis 24 Zeichen aus a bis z, 0 bis 9 und _. Bleibt fest.')),
		h('label', { for: 'reg-name' }, t('Name')), name, h('p.hint', {}, t('So stehst du auf den Brettern. Darf leer bleiben.')),
		h('label', { for: 'reg-pw' }, t('Passwort')), pw, h('p.hint', {}, t('Mindestens 8 Zeichen.')),
	], t('Konto anlegen'), async () => {
		const out = await api('/api/register', 'POST', { invite: open ? '' : key.value.trim(), handle: atless(handle.value), name: name.value, password: pw.value })
		app.replaceChildren()
		await start()
		toast(t('Willkommen, @{handle}', { handle: out.user.handle }))
	}, h('button.text-btn', { type: 'button', onclick: login }, t('Ich habe schon ein Konto')))
	// Steht der Schlüssel schon da, geht es mit dem Namen weiter.
	if (code) handle.focus()
}

async function overview() {
	let data = await api('/api/boards')
	const grid = h('div.tiles'), sharedGrid = h('div.tiles')
	const sharedHead = h('h2.shelf', {}, t('Mit dir geteilt'))
	// Nur beim ersten Mal hereinschweben, danach still aktualisieren.
	let first = true
	const fill = (el, boards, shared) => {
		el.replaceChildren(...boards.map((b, i) => tile(b, i, shared)))
		el.classList.toggle('few', boards.length < 3)
		if (!first) for (const t of el.children) t.style.animation = 'none'
	}
	const draw = () => {
		fill(grid, data.boards, false)
		if (!data.boards.length) grid.append(h('p.empty', {}, data.shared.length ? t('Noch kein eigenes Brett.') : t('Noch kein Brett. Leg eins an und gib den Link deinem Agent.')))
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
		h('header.top', {}, h('a.brand', { href: '/' }, h('img', { src: '/icon.svg', width: 28, height: 28, alt: '' }), 'Bierdeckel'), h('span.grow'), iconButton('search', t('Suchen (Strg K)'), () => openSearch()), themeButton(),
			data.me.admin ? iconButton('users', t('Verwaltung: Konten und Registrierung'), () => adminPanel(data.me)) : null,
			h('button.btn', { type: 'button', title: t('Dein Konto und der Link für alle Bretter'), onclick: () => account(data, who) }, icon('user'), who),
			h('button.btn.primary', { type: 'button', onclick: newBoard }, icon('plus'), h('span', {}, t('Neues Brett')))),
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
		h('div.mini', { 'aria-hidden': 'true', style: { '--lanes': Math.max(2, lanes.length) } }, lanes.length ? lanes.map(l => h('div.mini-lane', {}, l.map(s => h('div.mini-section', {}, s.cards.map(c => miniCard(b, c)))))) : h('span', {}, b.cards ? '' : t('Noch leer'))),
		h('div.tile-text', {},
			h('h2', {}, b.title),
			h('p.tile-meta', {}, shared ? `${t('von @{handle}', { handle: b.host.handle })} · ${ROLE_NAMES[b.role]} · ` : '', b.public ? `${t('öffentlich')} · ` : '', plural(b.cards, '1 Karte', '{n} Karten'), ' · ', ago(b.updated)),
			h('div.tile-foot', {},
				b.open && !shared ? h('span.asks', {}, plural(b.open, '1 Frage wartet auf dich', '{n} Fragen warten auf dich')) : null,
				here.map(a => h('span.agent', { style: penStyle(a.color) }, mark(a.color, isBusy(a.state.key)), `${a.name} ${a.state.text}`)))),
		shared ? null : h('div.tile-more', {}, iconButton('copy', t('„{title}“ kopieren', { title: b.title }), () => attempt(async () => {
			await api(`/api/boards/${b.id}/copy`, 'POST')
			toast(t('„{title}“ kopiert', { title: b.title }))
		})), iconButton('trash-2', t('„{title}“ löschen', { title: b.title }), () => attempt(async () => {
			await api(`/api/b/${b.id}`, 'DELETE')
			toast(t('„{title}“ gelöscht', { title: b.title }), { label: t('Rückgängig'), run: () => attempt(() => api(`/api/boards/${b.id}/restore`, 'POST')) })
		}))))
}

function newBoard() {
	const title = h('input', { id: 'nb-title', required: true, maxlength: 120, placeholder: t('Zum Beispiel: Balkon neu machen'), autocomplete: 'off' })
	const goal = h('textarea', { id: 'nb-goal', rows: 4, maxlength: 4000, placeholder: t('Was soll am Ende klar sein? Was weißt du schon?') })
	const d = dialog(t('Neues Brett'), h('form', {
		onsubmit: e => {
			e.preventDefault()
			attempt(async () => {
				const b = await api('/api/boards', 'POST', { title: title.value, goal: goal.value })
				location.href = `/b/${b.id}`
			})
		},
	}, h('label', { for: 'nb-title' }, t('Titel')), title, h('label', { for: 'nb-goal' }, t('Worum geht es?')), h('p.hint', {}, t('Das liest dein Agent als Auftrag. Darf leer bleiben.')), goal,
	h('footer', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, t('Abbrechen')), h('button.btn.primary', {}, t('Anlegen')))))
	title.focus()
}

const ROLE_NAMES = { view: t('Ansehen'), talk: t('Mitreden'), work: t('Mitarbeiten') }

function account(data, who) {
	const u = data.me
	const name = h('input', { id: 'acc-name', value: u.name, maxlength: 30, required: true, autocomplete: 'name' })
	const field = h('input.mono', { readonly: true, value: data.link, 'aria-label': t('Link für alle Bretter'), onfocus: e => e.target.select() })
	const current = h('input', { id: 'acc-current', type: 'password', required: true, autocomplete: 'current-password' })
	const next = h('input', { id: 'acc-next', type: 'password', required: true, minlength: 8, maxlength: 200, autocomplete: 'new-password' })
	const d = dialog(`@${u.handle}`,
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					const out = await api('/api/me', 'PATCH', { name: name.value })
					data.me = { ...data.me, ...out.user }
					name.value = out.user.name
					toast(t('Name gespeichert'))
				})
			},
		}, h('label', { for: 'acc-name' }, t('Name')), h('p.hint', {}, t('So stehst du auf den Brettern. Alte Karten behalten den alten Namen.')),
		h('div.copy-row', {}, name, h('button.btn', {}, t('Speichern')))),
		h('h3', {}, t('Sprache')),
		languagePicks(),
		h('h3', {}, t('Link für alle Bretter')),
		h('p', {}, t('Damit sieht ein Agent alle deine Bretter und kann selbst neue anlegen. Geteilte Bretter sieht er nicht.')),
		h('div.copy-row', {}, field, h('button.btn.primary', { type: 'button', onclick: async () => { await copy(field.value); toast(t('Link kopiert')) } }, icon('copy'), t('Kopieren'))),
		h('button.text-btn', {
			type: 'button',
			onclick: () => attempt(async () => {
				data.link = field.value = (await api('/api/me/key', 'POST')).link
				toast(t('Neuer Link. Der alte geht nicht mehr.'))
			}),
		}, t('Neuen Link erzeugen, der alte gilt dann nicht mehr')),
		h('h3', {}, t('Passwort ändern')),
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					await api('/api/me', 'PATCH', { current: current.value, password: next.value })
					current.value = next.value = ''
					toast(t('Passwort geändert. Andere Geräte sind jetzt abgemeldet.'))
				})
			},
		}, h('label', { for: 'acc-current' }, t('Bisheriges Passwort')), current, h('label', { for: 'acc-next' }, t('Neues Passwort')), h('p.hint', {}, t('Mindestens 8 Zeichen.')), next,
		h('footer', {}, h('button.btn', {}, icon('key-round'), t('Passwort ändern')))),
		h('footer.end', {}, h('button.btn', { type: 'button', onclick: () => attempt(async () => { await api('/api/logout', 'POST'); location.reload() }) }, icon('log-out'), t('Abmelden'))))
	d.classList.add('share', 'account')
	d.addEventListener('close', () => { who.textContent = `@${data.me.handle}` })
}

// Sprache der Oberfläche, nur für diesen Browser. Automatisch folgt den Browser-Einstellungen.
const languagePicks = () => h('div.picks', { role: 'radiogroup', 'aria-label': t('Sprache') }, [['auto', t('Automatisch')], ['de', 'Deutsch'], ['en', 'English']].map(([v, label]) => h('label', {}, h('input', {
	type: 'radio', name: 'lang', value: v, checked: langChoice === v,
	onchange: () => { setLang(v); location.reload() },
}), h('span', { lang: v === 'auto' ? lang : v }, label))))

const until = ts => new Date(ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })

async function adminPanel(me) {
	let a = await attempt(() => api('/api/admin'))
	if (!a) return
	const body = h('div')
	const d = dialog(t('Verwaltung'), body)
	d.classList.add('share', 'account')
	const note = h('input', { id: 'inv-note', maxlength: 60, autocomplete: 'off', placeholder: t('Für wen? Zum Beispiel: Max') })
	const reload = async () => {
		const next = await attempt(() => api('/api/admin'))
		if (next) { a = next; draw() }
	}
	const mode = h('div.picks', { role: 'radiogroup', 'aria-label': t('Registrierung') }, [['private', t('Privat')], ['public', t('Öffentlich')]].map(([v, label]) => h('label', {}, h('input', {
		type: 'radio', name: 'registration', value: v, checked: a.registration === v,
		onchange: () => attempt(async () => {
			await api('/api/admin', 'PATCH', { registration: v })
			toast(v === 'public' ? t('Jetzt kann sich jeder registrieren') : t('Registrieren geht jetzt nur mit Schlüssel'))
			reload()
		}),
	}), h('span', {}, label))))
	const modeHint = h('p.hint')
	const invites = h('ul.guests'), users = h('ul.guests')
	function draw() {
		modeHint.textContent = a.registration === 'public' ? t('Jeder mit der Adresse kann sich ein Konto anlegen.') : t('Neue Konten gehen nur mit einem Registrierungsschlüssel von dir.')
		// Offene Schlüssel zuerst, von den benutzten nur die letzten.
		const open = a.invites.filter(x => !x.used && !x.ended), done = a.invites.filter(x => x.used || x.ended).slice(0, 5)
		invites.hidden = !open.length && !done.length
		invites.replaceChildren(...[...open, ...done].map(x => h(`li${open.includes(x) ? '' : '.ended'}`, {},
			h('div.guest-name', {}, h('b', {}, x.note || t('Ohne Notiz')), h('small', {}, x.used ? t('benutzt von @{handle} {when}', { handle: x.user ?? '?', when: ago(x.used) }) : x.ended ? t('abgelaufen') : x.expires ? t('gilt bis {date}', { date: until(x.expires) }) : t('gilt unbegrenzt'))),
			open.includes(x) && iconButton('copy', t('Einladungslink kopieren'), async () => { await copy(x.link); toast(t('Einladungslink kopiert')) }),
			open.includes(x) && iconButton('trash-2', t('Schlüssel löschen'), () => attempt(async () => { await api(`/api/admin/invites/${encodeURIComponent(x.code)}`, 'DELETE'); toast(t('Schlüssel gelöscht')) }).then(reload)))))
		users.replaceChildren(...a.users.map(x => h(`li${x.blocked ? '.ended' : ''}`, {},
			h('div.guest-name', {}, h('b', {}, `@${x.handle}`), h('small', {}, [x.name, x.admin ? 'Admin' : '', x.blocked ? t('gesperrt') : ''].filter(Boolean).join(' · '))),
			x.id !== me.id && h('button.btn.small', {
				type: 'button',
				onclick: () => attempt(async () => {
					await api(`/api/admin/users/${x.id}`, 'PATCH', { blocked: !x.blocked })
					toast(t(x.blocked ? '@{handle} ist wieder frei' : '@{handle} ist gesperrt', { handle: x.handle }))
				}).then(reload),
			}, x.blocked ? t('Entsperren') : t('Sperren')))))
	}
	body.append(
		h('h3', {}, t('Registrierung')), mode, modeHint,
		h('h3', {}, t('Registrierungsschlüssel')),
		h('p', {}, t('Jeder Schlüssel gilt für ein Konto und 30 Tage. Du schickst der Person den Link.')),
		h('form', {
			onsubmit: e => {
				e.preventDefault()
				attempt(async () => {
					const x = await api('/api/admin/invites', 'POST', { note: note.value })
					await copy(x.link)
					toast(t('Einladungslink kopiert'))
					note.value = ''
					reload()
				})
			},
		}, h('label', { for: 'inv-note' }, t('Notiz')), h('div.copy-row', {}, note, h('button.btn.primary', {}, icon('user-plus'), t('Erzeugen und kopieren')))),
		invites,
		h('h3', {}, t('Konten')), users)
	draw()
}
