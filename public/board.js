import { h, icon, iconButton, markdown, api, ago, clock, attempt, copy, dialog, toast, penStyle, paintPen, mark, stateOf, isBusy, isHere, since, syncClock, onTheme, themeButton } from './util.js'
import { createCamera } from './camera.js'
import { createMinimap } from './minimap.js'
import { createFilm, SPEED } from './film.js'
import { openSearch, onSearchKey } from './search.js'
import { KINDS, s as svgEl } from './kinds.js'
import { emptyTable, looksLikeTable } from './table.js'
import { readDelimited, tableFrom } from './sheet.js'
import { t as tr, plural, LOCALE } from './i18n.js'

const COL = 300, GAP = 16, PAD = 20, SECTION = COL * 2 + GAP + PAD * 2, GUTTER = 64, HEAD = 64
const FAR = 0.5 // darunter zeigen Karten nur noch ihren Kern
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const small = matchMedia('(max-width: 760px)')
const byOrder = (a, b) => a.order - b.order || a.ts - b.ts
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const VISUAL = ['diagram', 'mock', 'image', 'svg', 'mindmap', 'matrix', 'chart', 'table']
const isOpen = c => (c.kind === 'question' && !c.answered) || (c.kind === 'options' && c.decided == null)

export function openBoard(boardId, app) {
	const url = path => `/api/b/${boardId}${path}`
	const s = { board: {}, actors: {}, presence: {}, sections: new Map(), cards: new Map(), links: new Map(), events: [], me: '', owner: false, link: '' }
	const nodes = new Map() // ID → Element auf dem Brett
	const rects = new Map() // ID → {x, y, w, h} in Brettkoordinaten
	const pens = new Map() // Agent → Stift
	let follow = localStorage.getItem('follow') !== '0'
	let selected = null, hovered = null, editing = null, connecting = null, draft = null, drag = null
	let ready = false, version = null, fitted = false, full = false, tour = null, big = null
	const isList = () => small.matches && !full
	const penOf = name => penStyle(s.actors[name]?.color)
	// Gäste mit eingeschränktem Link: view schaut zu, talk redet mit, work legt an und ändert Eigenes. Der Server prüft das noch einmal.
	const can = what => !s.role || s.role === 'work' || (what === 'talk' && s.role === 'talk')
	const ours = x => !s.role || (s.role === 'work' && x?.share === s.share)
	const nameOf = name => name === s.me ? 'dir' : name

	// ------------------------------------------------------------ Gerüst

	const titleEl = h('button.board-title', { type: 'button', title: tr('Titel und Auftrag ändern'), onclick: editBoard })
	const agentsEl = h('div.agents')
	const waitingBtn = h('button.waiting', { type: 'button', hidden: true, title: tr('Zur nächsten offenen Frage'), onclick: nextOpen })
	const arrows = svgEl('svg', { class: 'arrows' })
	arrows.innerHTML = '<defs><marker id="tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 8 5 1 9" fill="none" stroke="context-stroke" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>'
	const tags = h('div.arrow-tags')
	const slot = h('div.slot', { hidden: true })
	const world = h('div.world', {}, slot, arrows, tags)
	const dots = h('div.dots')
	const viewport = h('div.viewport', { tabindex: -1 }, dots, world)
	const emptyEl = h('div.start', { hidden: true })
	const modeEl = h('div.mode', { hidden: true })
	const dropEl = h('div.dropzone', { hidden: true }, h('p', {}, icon('image'), tr('Bild hier ablegen')))
	const guestEl = h('span.guest', { hidden: true })
	const joinBtn = h('button.btn.primary', { type: 'button', hidden: true, onclick: joinDialog }, icon('user-plus'), h('span', {}, tr('Mitmachen')))
	const zoomEl = h('button.zoom', { type: 'button', title: tr('Auf 100 % stellen'), onclick: () => zoomTo(1) })
	const followBtn = h('button.tool', { type: 'button', title: tr('Zum Stift des Agents fliegen und ihm folgen'), onclick: toggleFollow }, icon('locate-fixed'), h('span', {}, tr('Mitlaufen')))
	const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => { addImages([...picker.files]); picker.value = '' } })
	const tools = h('div.tools', { role: 'toolbar', 'aria-label': tr('Werkzeuge') },
		h('button.tool.only-write', { type: 'button', title: tr('Notiz (N). Oder doppelt aufs Brett klicken.'), onclick: () => startDraft() }, icon('sticky-note'), h('span', {}, tr('Notiz'))),
		h('button.tool.only-write', { type: 'button', title: tr('Bild hinzufügen. Einfügen und Reinziehen geht auch.'), onclick: () => picker.click() }, icon('image'), h('span', {}, tr('Bild'))),
		h('button.tool.only-write', { type: 'button', title: tr('Tabelle wie in Excel. Aus Excel kopierte Zellen kannst du auch einfach aufs Brett einfügen.'), onclick: () => newTable() }, icon('sheet'), h('span', {}, tr('Tabelle'))),
		h('button.tool.only-write', { type: 'button', title: tr('Neuer Bereich'), onclick: newSection }, icon('square-dashed'), h('span', {}, tr('Bereich'))),
		h('span.rule.canvas-only.only-write'),
		h('div.canvas-only.zoomer', {}, iconButton('minus', tr('Kleiner'), () => zoomTo(camera.target.z / 1.3)), zoomEl, iconButton('plus', tr('Größer'), () => zoomTo(camera.target.z * 1.3)), iconButton('maximize', tr('Alles zeigen (F)'), () => fit(true)), iconButton('layout-grid', tr('Aufräumen'), tidy, '.only-owner')),
		h('span.rule.canvas-only'),
		followBtn, iconButton('maximize-2', tr('Vollbild (V)'), () => setFull(true)), picker)
	const feed = h('ol.feed')
	const listenEl = h('p.listen')
	const notifyBtn = h('button.notify.canvas-only', { type: 'button', onclick: toggleNotify })
	const say = h('textarea', { rows: 1, placeholder: tr('An alle Agents schreiben'), 'aria-label': tr('Nachricht an alle Agents'), oninput: e => grow(e.target), onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendSay() } } })
	const side = h('aside.side', { 'aria-label': tr('Live-Verlauf') }, feed, h('div.say', {}, listenEl, notifyBtn, h('form.only-talk', { onsubmit: e => { e.preventDefault(); sendSay() } }, say, iconButton('send', tr('Senden'), sendSay, '.solid'))))
	const tabs = h('nav.tabs', {}, ...[['board', tr('Brett')], ['live', 'Live']].map(([id, label]) => h('button', { type: 'button', 'data-tab': id, onclick: () => showTab(id) }, label)))
	const offline = h('div.offline', { hidden: true }, tr('Verbindung weg, ich versuche es weiter'))
	const tourText = h('button.tour-text', { type: 'button', title: tr('Ganzes Brett zeigen (F)'), onclick: () => fit(true) })
	const tourFollow = h('button.icon-btn', { type: 'button', title: tr('Mitlaufen'), 'aria-label': tr('Mitlaufen'), onclick: toggleFollow }, icon('locate-fixed'))
	const playBtn = iconButton('play', tr('Film abspielen (Z)'), () => film.active ? film.toggle() : startFilm())
	const soundBtn = iconButton('volume-2', tr('Stimme (T)'), voiceDialog)
	const speedOut = h('output', {})
	// Nach dem Ziehen den Fokus abgeben, damit Leertaste und Pfeile wieder den Film steuern.
	const speedIn = h('input', { type: 'range', ...SPEED, 'aria-label': tr('Geschwindigkeit'), oninput: e => setSpeed(+e.target.value), onpointerup: e => e.target.blur() })
	const speedEl = h('label.speed', { title: tr('Geschwindigkeit (+ und −), Doppelklick für normal'), ondblclick: () => setSpeed(1) }, speedIn, speedOut)
	const captionEl = h('p.caption', { 'aria-live': 'off' })
	const chapterEl = h('div.chapter', { hidden: true })
	const stageBar = h('div.stage-bar', { role: 'toolbar', 'aria-label': tr('Vollbild') },
		iconButton('chevron-left', tr('Zurück (Pfeil links)'), () => step(-1)), tourText, iconButton('chevron-right', tr('Weiter (Pfeil rechts)'), () => step(1)), h('span.rule'),
		playBtn, tourFollow, speedEl, soundBtn, iconButton('shrink', tr('Vollbild beenden (Esc)'), () => setFull(false)))

	const camera = createCamera({ world, viewport, calm, onMove: moved, limit })
	const film = createFilm({ url, captionEl, host: {
		show: showScene, settle: settleScene, reading,
		exists: x => x.kind !== 'card' && x.kind !== 'thought' || nodes.has(x.id),
		busy: () => !!(editing || draft || drag || connecting || document.querySelector('dialog[open]') || document.activeElement?.closest?.('.card textarea')),
		voiced: () => full,
		changed: filmChanged, stopped: filmStopped,
	} })
	const minimap = createMinimap({ camera, viewport, rects, kindOf: id => s.sections.has(id) ? 'section' : s.cards.has(id) ? 'card' : '', colorOf: id => penOf(s.cards.get(id)?.by)['--mark'].slice(4, -1) })

	if (localStorage.getItem('side') === '0' || (innerWidth < 1180 && localStorage.getItem('side') !== '1')) document.body.classList.add('no-side')
	app.replaceChildren(h('div.board', {}, viewport,
		h('header.head', {},
			h('div.pill', {}, h('a.icon-btn.only-account', { href: '/', title: tr('Alle Bretter'), 'aria-label': tr('Alle Bretter') }, icon('arrow-left')), titleEl), agentsEl, h('span.grow'), waitingBtn,
			h('div.pill', {},
				iconButton('search', tr('Suchen (Strg K)'), find),
				iconButton('list-checks', tr('Stand: was ist offen, was ist entschieden (S)'), standDialog),
				h('span.theme-slot', {}, themeButton()),
				iconButton('panel-right', tr('Verlauf ein- und ausblenden'), () => {
					localStorage.setItem('side', document.body.classList.toggle('no-side') ? '0' : '1')
				}, '.canvas-only'),
				guestEl, joinBtn, h('button.btn.primary.only-write', { type: 'button', onclick: shareDialog }, icon('link'), h('span', {}, tr('Teilen'))))),
		tabs, side, emptyEl, modeEl, minimap.el, tools, captionEl, chapterEl, stageBar, offline, dropEl))
	showTab('board')
	setFollow(follow)
	setList()

	function setList() {
		document.body.classList.toggle('list', isList())
		if (isList()) {
			camera.stop()
			world.removeAttribute('style')
			world.classList.remove('moving')
		}
	}
	function showTab(id) {
		document.body.dataset.tab = id
		for (const b of tabs.children) b.setAttribute('aria-current', b.dataset.tab === id)
		if (id === 'live') feed.scrollTop = feed.scrollHeight
	}
	function grow(t) {
		t.style.height = 'auto'
		t.style.height = `${Math.min(t.scrollHeight + 2, 180)}px`
	}
	function sendSay() {
		const text = say.value.trim()
		if (text) attempt(async () => {
			await api(url('/say'), 'POST', { text })
			say.value = ''
			grow(say)
		})
	}

	// ------------------------------------------------------------ Verbindung

	// Links mit #karte (aus der Suche oder verschickt) führen direkt an die richtige Stelle.
	function openHash() {
		let want = location.hash.slice(1)
		try { want = decodeURIComponent(want) } catch {}
		if (!ready || !want || !s.cards.has(want)) return
		history.replaceState(null, '', location.pathname)
		setFollow(false)
		select(want)
		show(want, true)
	}
	addEventListener('hashchange', openHash)

	const live = new EventSource(url('/stream'))
	live.onopen = () => { offline.hidden = true }
	live.onerror = () => {
		offline.hidden = false
		// Der Server hat abgelehnt und der Browser versucht es nicht weiter. Neu geladen zeigt die Seite, ob der Zugang weg ist.
		if (live.readyState === 2) setTimeout(() => fetch(url('')).then(r => r.status < 500 ? location.reload() : live.onerror(), () => live.onerror()), 2000)
	}
	live.onmessage = e => {
		const m = JSON.parse(e.data)
		if (m.type === 'hello') {
			if (version && version !== m.version && !editing && !draft) return location.reload()
			if (ready && s.role !== m.role) return location.reload()
			version = m.version
			film.voices = m.voices
			filmChanged()
			syncClock(m.now)
			Object.assign(s, { board: m.board, actors: m.actors, presence: m.presence, me: m.me, owner: m.owner, role: m.role, share: m.share, member: m.member, visitor: m.visitor, host: m.host, link: m.link, events: m.events })
			document.body.classList.toggle('no-talk', !can('talk'))
			document.body.classList.toggle('no-write', !can('write'))
			document.body.classList.toggle('no-owner', !s.owner)
			document.body.classList.toggle('no-account', !s.owner && !s.member)
			guestEl.hidden = !s.role
			drawJoin()
			drawNotify()
			guestEl.textContent = s.visitor ? tr('Öffentlich') : { view: tr('Nur ansehen'), talk: tr('Mitreden'), work: tr('Mitarbeiten') }[s.role] || ''
			guestEl.title = !s.role ? '' : m.expires ? tr('Du bist als „{name}“ hier, bis {date}', { name: s.me, date: new Date(m.expires).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }) }) : tr('Du bist als „{name}“ hier', { name: s.me })
			for (const [key, list] of [['sections', m.sections], ['cards', m.cards], ['links', m.links]]) {
				const ids = new Set(list.map(i => i.id))
				for (const id of s[key].keys()) if (!ids.has(id)) drop(id)
				list.forEach(put)
			}
			drawFeed()
			header()
			ready = true
			schedule()
			setTimeout(openHash, 350)
		} else if (m.type === 'actors') {
			s.actors = m.actors
			header()
		} else if (m.type === 'board') {
			Object.assign(s.board, m.board)
			drawJoin()
			header()
		} else if (m.type === 'presence') {
			const { type, name, ...p } = m
			s.presence[name] = p
			if (isList() && p.thought) setTimeout(placePens, 12100)
			header()
			placePens()
			if (p.thought && p.card && p.doing === 'think') followTo(p.card, name, 'thought')
		} else if (m.type === 'change') {
			m.removed?.forEach(drop)
			for (const i of m.items || []) put(i, m.event)
			if (m.event) addEvent(m.event)
			header()
			if (m.event) alertFor(m.event)
			schedule()
			if (m.event && m.event.by !== s.me && ['card', 'edit', 'comment'].includes(m.event.type)) requestAnimationFrame(() => followTo(m.event.card, m.event.by, m.event.type === 'card' ? 'card' : 'look'))
		}
	}
	setInterval(() => { header(); placePens() }, 5000)

	const mapOf = type => ({ section: s.sections, card: s.cards, link: s.links })[type]

	function put(item, event) {
		const map = mapOf(item.type)
		const old = map.get(item.id)
		if (old && old.rev >= item.rev) return
		map.set(item.id, item)
		if (big?.id === item.id) big.el.update?.(item)
		if (item.type === 'link') return
		let el = nodes.get(item.id)
		const fresh = !el
		if (fresh) {
			el = item.type === 'section' ? h('section.section', { 'data-id': item.id }) : h('article.card', { 'data-id': item.id, tabindex: 0 })
			nodes.set(item.id, el)
			world.append(el)
			if (item.type === 'card') sizes.observe(el)
			if (ready && !calm.matches) {
				el.classList.add('new')
				setTimeout(() => el.classList.remove('new'), 900)
			}
		}
		// Nur Verschieben ändert den Inhalt nicht.
		const face = JSON.stringify({ ...item, rev: 0, order: 0, x: 0, y: 0, section: 0 })
		if (el.face === face || editing === item.id) return
		el.face = face
		item.type === 'section' ? drawSection(el, item) : drawCard(el, item)
		if (ready && fresh && item.type === 'card' && event && !calm.matches) {
			el.media?.play?.()
			if (event.by !== s.me) write(el)
		}
	}
	function drop(id) {
		for (const map of [s.sections, s.cards, s.links]) map.delete(id)
		const el = nodes.get(id)
		if (el) {
			sizes.unobserve(el)
			nodes.delete(id)
			if (ready && !calm.matches && !isList() && id !== 'draft') {
				el.classList.add('gone')
				setTimeout(() => el.remove(), 220)
			} else el.remove()
		}
		rects.delete(id)
		if (selected === id) selected = null
		if (hovered === id) hovered = null
		if (editing === id) editing = null
		if (tour === id) endFocus()
	}

	// Neue Karten schreiben sich Wort für Wort hin.
	function write(el) {
		const texts = []
		for (const part of el.querySelectorAll('[data-write]')) {
			const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
			while (walk.nextNode()) if (walk.currentNode.data.trim()) texts.push(walk.currentNode)
		}
		const split = t => t.data.match(/\S+\s*|\s+/g) || []
		const step = Math.min(38, 1800 / Math.max(texts.flatMap(split).length, 1))
		let n = 0
		const wrapped = texts.map(t => {
			const box = document.createElement('span')
			for (const w of split(t)) box.append(h('span.word', { style: { 'animation-delay': `${Math.round(180 + n++ * step)}ms` } }, w))
			t.replaceWith(box)
			return [box, t]
		})
		setTimeout(() => wrapped.forEach(([box, t]) => box.replaceWith(t)), n * step + 700)
	}

	// ------------------------------------------------------------ Zeichnen

	function drawSection(el, x) {
		el.replaceChildren(
			h('header', {}, h('h2', {}, x.title), h('div.section-tools', {},
				can('write') && iconButton('plus', tr('Notiz in „{title}“', { title: x.title }), () => startDraft({ section: x.id })),
				ours(x) && iconButton('pencil', tr('Umbenennen'), () => renameSection(x)),
				ours(x) && iconButton('trash-2', tr('Bereich löschen'), () => remove('sections', x.id, tr('„{title}“ gelöscht', { title: x.title }))))),
			h('div.intro', {}, x.text && h('p', {}, x.text)))
	}

	// Was nur den Stand ändert (Entscheidung, Häkchen), zeichnet die Grafik nicht neu.
	const mediaKey = c => JSON.stringify([c.kind, c.by, c.options, c.mermaid, c.chart, c.unit, c.data, c.labels, c.series, c.svg, c.stats, c.axes, c.items, c.root, c.html, c.height, c.file, c.wide, c.columns, c.rows, c.total, c.steps?.map(x => [x.text, x.when]), c.kind === 'chart' && c.title])
	const ctxOf = () => ({
		owner: s.owner, own: ours, url, resize: schedule, canWrite: can('write'), enlarge: c => enlarge(c),
		name: n => nameOf(n),
		post: (path, data) => attempt(async () => {
			const out = await api(url(path), 'POST', data)
			const id = path.match(/^\/cards\/(.+)\/decide$/)?.[1]
			if (id && data.option !== null) offerNext(id)
			return out
		}),
		patch: (id, data) => attempt(() => api(url(`/cards/${id}`), 'PATCH', data)),
		broken: (c, text) => { if (!s.role && c.brokenRev !== c.rev) api(url(`/cards/${c.id}/broken`), 'POST', { text }).catch(() => {}) },
	})

	// Was von weit weg zu lesen ist: groß gesetzter Titel und der Anfang des Textes.
	const plain = t => (t || '').slice(0, 4000).replace(/```[\s\S]*?```/g, ' ').replace(/^[ \t:|-]+$/gm, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*[-*]\s+/gm, '').replace(/[*_`>#|]+/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 500)
	function gist(c) {
		const title = c.title || plain(c.text).slice(0, 120)
		return h('div.gist', { 'aria-hidden': 'true' }, h('p', {}, title),
			c.kind === 'options' ? h('ul', {}, c.options.map((o, i) => h(`li${c.decided === i ? '.chosen' : ''}${o.recommended ? '.tip-one' : ''}`, {}, c.decided === i && icon('check'), o.title)))
				: c.kind === 'steps' ? h('ol', {}, c.steps.map(x => h(`li.${x.status}`, {}, x.text)))
				: c.title && c.text && h('small', {}, plain(c.text)))
	}

	function drawCard(el, c) {
		const keep = ['new', 'selected', 'focus', 'arrived', 'off', 'unborn'].filter(k => el.classList.contains(k))
		el.className = `card kind-${c.kind}`
		el.classList.add(...keep)
		el.classList.toggle('open', isOpen(c))
		el.classList.toggle('human', !!s.actors[c.by]?.human)
		el.classList.toggle('visual', VISUAL.includes(c.kind) || c.kind === 'stats')
		paintPen(el, s.actors[c.by]?.color)
		const key = mediaKey(c)
		if (el.mediaKey !== key || !el.media) {
			el.mediaKey = key
			// Eine Karte, die sich nicht zeichnen lässt, darf nicht das ganze Brett mitreißen.
			try { el.media = KINDS[c.kind]?.(c, ctxOf()) || null } catch (e) {
				console.error(c.id, e)
				el.media = h('p.error', {}, tr('Diese Karte lässt sich nicht zeichnen.'))
			}
		}
		el.media?.update?.(c)
		const votes = Object.entries(c.votes)
		const mine = c.votes[s.me] || 0
		const vote = v => attempt(() => api(url(`/cards/${c.id}/vote`), 'POST', { value: mine === v ? 0 : v }))
		const tally = v => votes.filter(([, x]) => x === v).map(([n]) => n)
		el.reply ||= replyForm(c)
		const parts = [
			c.kind === 'image' && el.media,
			h('div.by', {}, mark(s.actors[c.by]?.color), h('b', {}, c.by === s.me ? tr('Du') : c.by), h('time', { title: new Date(c.ts).toLocaleString(LOCALE) }, clock(c.ts)), isOpen(c) && h('span.needs', {}, s.role ? tr('wartet auf {name}', { name: s.host }) : tr('wartet auf dich'))),
			c.title && h('h3', { 'data-write': true }, c.title),
			c.text && markdown(c.text),
			c.kind !== 'image' && el.media,
			votes.length > 0 && h('div.votes', {}, [[1, 'thumbs-up', tr('Dafür')], [-1, 'thumbs-down', tr('Dagegen')]].map(([v, i, l]) => tally(v).length ? h(`span${mine === v ? '.mine' : ''}`, { title: `${l}: ${tally(v).join(', ')}` }, icon(i), tally(v).map(n => n === s.me ? 'du' : n).join(', ')) : null)),
			c.comments.length > 0 && h('ul.comments', {}, c.comments.map(k => h('li', { style: penOf(k.by) }, mark(s.actors[k.by]?.color), h('div', {}, h('b', {}, k.by === s.me ? tr('Du') : k.by), markdown(k.text))))),
			can('talk') && el.reply,
			h('div.card-tools', { role: 'toolbar', 'aria-label': tr('Karte') },
				can('talk') && iconButton('message-circle', tr('Antworten'), () => { select(c.id); el.querySelector('.reply textarea')?.focus({ preventScroll: !isList() }) }),
				can('talk') && iconButton('thumbs-up', tr('Dafür'), () => vote(1), mine === 1 ? '.on' : ''),
				can('talk') && iconButton('thumbs-down', tr('Dagegen'), () => vote(-1), mine === -1 ? '.on' : ''),
				can('write') && iconButton('spline', tr('Pfeil ziehen'), () => startConnect(c.id), '.canvas-only'),
				VISUAL.includes(c.kind) && (c.kind === 'table' ? iconButton('sheet', ours(c) ? tr('Tabelle bearbeiten') : tr('Tabelle groß zeigen'), () => enlarge(c)) : iconButton('expand', tr('Groß zeigen'), () => enlarge(c))),
				ours(c) && iconButton('pencil', tr('Bearbeiten'), () => edit(c.id)),
				ours(c) && iconButton('trash-2', tr('Löschen'), () => remove('cards', c.id, tr('Karte gelöscht')))),
			!el.classList.contains('visual') && gist(c),
		].filter(Boolean)
		// Nur Geändertes tauschen: Umhängen würde Entwürfe (iframes) neu laden und das Antwortfeld leeren.
		for (const old of [...el.childNodes]) if (!parts.includes(old)) old.remove()
		parts.forEach((p, i) => { if (el.childNodes[i] !== p) el.insertBefore(p, el.childNodes[i] || null) })
	}

	function replyForm(c) {
		const t = h('textarea', { rows: 1, placeholder: c.kind === 'question' ? tr('Deine Antwort') : tr('Antworten'), 'aria-label': tr('Antworten'), oninput: e => grow(e.target), onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go() } } })
		const go = () => t.value.trim() && attempt(async () => {
			const text = t.value.trim()
			const was = isOpen(c)
			await api(url(`/cards/${c.id}/comments`), 'POST', { text })
			if (was && !s.role) offerNext(c.id)
			t.value = ''
			grow(t)
		})
		return h('form.reply', { onsubmit: e => { e.preventDefault(); go() } }, t, iconButton('send', tr('Senden'), go, '.solid'))
	}

	onTheme(() => { for (const el of nodes.values()) el.media?.theme?.() })

	function enlarge(c) {
		c = s.cards.get(c.id) || c
		const el = KINDS[c.kind](c, { ...ctxOf(), resize() {}, broken() {}, large: true })
		if (c.kind === 'mock') el.style.height = '100%'
		const box = h(`div.large.large-${c.kind}`, { style: penOf(c.by) }, el)
		const d = dialog(c.title || tr('Bild'), box)
		d.classList.add('big')
		el.play?.()
		// Tabellen bleiben live: Was andere ändern, kommt hier an.
		big = { id: c.id, el }
		d.addEventListener('close', () => { if (big?.el === el) big = null })
	}

	// Neue Tabelle: leer zum Ausfüllen, aus der Zwischenablage oder aus einer CSV-Datei.
	function newTable(data = emptyTable(), at = null) {
		if (!can('write')) return
		return attempt(async () => {
			const where = at ? (sectionAt(at) ? { section: sectionAt(at) } : { x: Math.round(at.x), y: Math.round(at.y) }) : centreSpot()
			const { id } = await api(url('/cards'), 'POST', { ...data, ...where })
			for (let i = 0; i < 40 && !s.cards.has(id); i++) await new Promise(r => setTimeout(r, 50))
			show(id)
			if (s.cards.has(id)) enlarge(s.cards.get(id))
		})
	}
	function centreSpot() {
		const first = [...s.sections.values()].sort(byOrder)
		if (isList()) return first.length ? { section: first.at(-1).id } : {}
		const b = viewport.getBoundingClientRect(), [x, y] = centre()
		const p = toWorld({ clientX: b.left + x, clientY: b.top + y })
		const section = sectionAt(p)
		return section ? { section } : { x: Math.round(p.x - 300), y: Math.round(p.y - 160) }
	}
	function tableOf(text, title) {
		const grid = readDelimited(text)
		if (grid.length < 2) return null
		return { kind: 'table', title, ...tableFrom(grid) }
	}

	// ------------------------------------------------------------ Anordnung

	const sizes = new ResizeObserver(() => schedule())
	new ResizeObserver(() => minimap.update()).observe(viewport)
	let frame = 0
	function schedule() {
		if (!frame) frame = requestAnimationFrame(() => { frame = 0; layout() })
	}
	function place(el, r) {
		el.style.transform = `translate(${r.x}px, ${r.y}px)`
	}
	// Beim Ziehen gilt schon der Platz, an dem die Karte landen würde. So rücken die anderen live zur Seite.
	const spot = c => drag?.type === 'card' && drag.id === c.id && drag.target ? { ...c, ...drag.target } : c

	function layout() {
		if (!ready) return
		const sections = [...s.sections.values()].sort(byOrder)
		const cards = [...s.cards.values(), ...(draft ? [draft] : [])].map(spot)
		emptyEl.hidden = cards.length > 0 || sections.length > 0
		if (!emptyEl.hidden && !emptyEl.childNodes.length) drawStart()
		document.body.classList.toggle('bare', cards.length < 4)

		if (isList()) {
			let n = 0
			for (const x of sections) {
				listStyle(nodes.get(x.id), n++)
				for (const c of cards.filter(c => c.section === x.id).sort(byOrder)) listStyle(nodes.get(c.id), n++)
			}
			for (const c of cards.filter(c => !c.section)) listStyle(nodes.get(c.id), n++)
			placePens()
			cull()
			return
		}

		const before = new Set(rects.keys())
		rects.clear()
		const local = new Map()
		for (const x of sections) {
			const el = nodes.get(x.id)
			el.style.width = `${SECTION}px`
			const head = el.lastElementChild.offsetHeight
			const mine = cards.filter(c => c.section === x.id).sort(byOrder)
			const y = [head, head]
			const at = []
			mine.forEach((c, i) => {
				const even = y[0] === y[1]
				// Eine Karte ohne Nachbarin nimmt die ganze Breite, sonst bleibt ein Loch.
				const wide = c.wide || (even && (mine[i + 1]?.wide || (i === mine.length - 1 && c.kind !== 'image' && c.id !== 'draft')))
				const w = wide ? COL * 2 + GAP : COL
				const card = nodes.get(c.id)
				card.style.width = `${w}px`
				const col = wide || y[0] <= y[1] ? 0 : 1
				const top = wide ? Math.max(...y) : y[col]
				const r = { x: PAD + col * (COL + GAP), y: top, w, h: card.offsetHeight }
				at.push([c.id, r])
				if (wide) y[0] = y[1] = top + r.h + GAP
				else y[col] = top + r.h + GAP
			})
			local.set(x.id, { at, h: Math.max(...y, head + 64) - GAP + PAD })
		}

		const fixed = sections.filter(x => x.x !== null).map(x => ({ id: x.id, x: x.x, y: x.y, w: SECTION, h: local.get(x.id).h }))
		const lane = [0, 0, 0]
		for (const x of sections) {
			let r = fixed.find(f => f.id === x.id)
			if (!r) {
				r = { x: x.lane * (SECTION + GUTTER), y: lane[x.lane], w: SECTION, h: local.get(x.id).h }
				for (let moved = true; moved;) {
					moved = false
					for (const f of fixed) if (r.x < f.x + f.w && f.x < r.x + r.w && r.y < f.y + f.h + HEAD && f.y < r.y + r.h + HEAD) {
						r.y = f.y + f.h + HEAD + 32
						moved = true
					}
				}
				lane[x.lane] = r.y + r.h + HEAD + 32
			}
			if (drag?.type === 'section' && drag.id === x.id) Object.assign(r, { x: drag.x, y: drag.y })
			rects.set(x.id, r)
			const el = nodes.get(x.id)
			el.style.height = `${r.h}px`
			settle(el, r, before.has(x.id))
			for (const [id, c] of local.get(x.id).at) rects.set(id, { ...c, x: c.x + r.x, y: c.y + r.y })
		}
		let gap = null
		for (const c of cards) {
			const el = nodes.get(c.id)
			if (!c.section) {
				el.style.width = `${c.wide ? COL * 2 + GAP : COL}px`
				rects.set(c.id, { x: c.x, y: c.y, w: el.offsetWidth, h: el.offsetHeight })
			}
			const r = rects.get(c.id)
			if (!r) continue
			if (drag?.type === 'card' && drag.id === c.id) {
				if (c.section) gap = r
				place(el, drag)
				rects.set(c.id, { ...r, x: drag.x, y: drag.y })
			} else settle(el, r, before.has(c.id))
		}
		slot.hidden = !gap
		if (gap) {
			Object.assign(slot.style, { width: `${gap.w}px`, height: `${gap.h}px` })
			place(slot, gap)
		}
		drawArrows()
		placePens()
		minimap.update()
		cull()
		if (!fitted && rects.size) {
			fitted = true
			fit(false)
		} else if (tour && !camera.busy && !drag) focusOn(tour)
	}
	function settle(el, r, known) {
		if (!known) {
			el.style.transition = 'none'
			place(el, r)
			el.offsetWidth
			el.style.transition = ''
		}
		place(el, r)
	}
	function listStyle(el, n) {
		for (const p of ['transform', 'width', 'height', 'transition']) el.style.removeProperty(p)
		el.style.order = n
	}
	small.addEventListener('change', () => { fitted = false; setList(); schedule() })
	document.fonts?.ready.then(() => { schedule(); if (pinned) feed.scrollTop = feed.scrollHeight })

	// ------------------------------------------------------------ Pfeile

	const lines = new Map()
	function drawArrows() {
		for (const [id, a] of lines) if (!s.links.has(id) || !rects.has(s.links.get(id).from) || !rects.has(s.links.get(id).to)) {
			a.g.remove()
			a.tag.remove()
			lines.delete(id)
		}
		for (const l of s.links.values()) {
			const a = rects.get(l.from), b = rects.get(l.to)
			if (!a || !b) continue
			const { d, x, y } = route(a, b)
			let el = lines.get(l.id)
			if (!el) {
				const hit = svgEl('path', { class: 'hit' }), line = svgEl('path', { class: 'line', 'marker-end': 'url(#tip)' })
				const open = e => { e.stopPropagation(); arrowDialog(s.links.get(l.id)) }
				el = { g: svgEl('g', { class: 'arrow', onclick: open }, hit, line), hit, line, tag: h('button', { type: 'button', onclick: open }) }
				arrows.append(el.g)
				tags.append(el.tag)
				lines.set(l.id, el)
				if (ready && fitted && !calm.matches) {
					line.setAttribute('d', d)
					const n = line.getTotalLength()
					line.animate([{ strokeDasharray: `${n} ${n}`, strokeDashoffset: n }, { strokeDasharray: `${n} ${n}`, strokeDashoffset: 0 }], { duration: 700, delay: 300, fill: 'backwards', easing: 'cubic-bezier(.5,0,.2,1)' })
					el.tag.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, delay: 900, fill: 'backwards' })
				}
			}
			for (const p of [el.hit, el.line]) {
				p.setAttribute('d', d)
				p.style.d = `path("${d}")`
			}
			paintPen(el.g, s.actors[l.by]?.color)
			paintPen(el.tag, s.actors[l.by]?.color)
			el.g.classList.toggle('still', !!drag)
			el.tag.hidden = !l.label
			el.tag.textContent = el.tag.title = l.label
			el.tag.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`
		}
	}

	function route(a, b) {
		const side = b.x >= a.x + a.w ? 1 : a.x >= b.x + b.w ? -1 : 0
		const down = b.y >= a.y ? 1 : -1
		let p, n, c1, c2
		if (side) {
			p = [side > 0 ? a.x + a.w : a.x, a.y + Math.min(a.h / 2, 60)]
			n = [side > 0 ? b.x - 5 : b.x + b.w + 5, b.y + Math.min(b.h / 2, 60)]
			const d = Math.max(28, Math.abs(n[0] - p[0]) / 2)
			c1 = [p[0] + side * d, p[1]]
			c2 = [n[0] - side * d, n[1]]
		} else {
			const x = (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2
			p = [x, down > 0 ? a.y + a.h : a.y]
			n = [x, down > 0 ? b.y - 5 : b.y + b.h + 5]
			const gap = Math.abs(n[1] - p[1])
			if (gap > 120) {
				// Liegen Karten dazwischen, läuft der Pfeil außen herum.
				p = [a.x, a.y + Math.min(a.h / 2, 60)]
				n = [b.x - 5, b.y + Math.min(b.h / 2, 60)]
				c1 = [p[0] - 48, p[1]]
				c2 = [n[0] - 48, n[1]]
			} else {
				c1 = [x, p[1] + down * gap / 2]
				c2 = [x, n[1] - down * gap / 2]
			}
		}
		// Bei langen Pfeilen steht der Text in der Lücke vor dem Ziel, sonst in der Mitte.
		const far = side && Math.abs(n[0] - p[0]) > 200
		const r = v => v.map(i => Math.round(i * 10) / 10).join(' ')
		return { d: `M ${r(p)} C ${r(c1)} ${r(c2)} ${r(n)}`, x: far ? n[0] - side * 44 : (p[0] + 3 * c1[0] + 3 * c2[0] + n[0]) / 8, y: far ? n[1] : (p[1] + 3 * c1[1] + 3 * c2[1] + n[1]) / 8 }
	}

	function arrowDialog(l) {
		if (!ours(l)) return
		const input = h('input', { id: 'arrow-label', value: l.label, maxlength: 80, autocomplete: 'off' })
		const d = dialog(tr('Pfeil'), h('form', { onsubmit: e => { e.preventDefault(); attempt(async () => { await api(url(`/links/${l.id}`), 'PATCH', { label: input.value }); d.close() }) } },
			h('label', { for: 'arrow-label' }, tr('Beschriftung')), input,
			h('footer', {}, h('button.btn', { type: 'button', onclick: () => { d.close(); remove('links', l.id, tr('Pfeil gelöscht')) } }, icon('trash-2'), tr('Löschen')), h('button.btn.primary', {}, tr('Speichern')))))
		input.focus()
	}

	// ------------------------------------------------------------ Stifte der Agents

	const openOf = name => order().filter(c => c.by === name && isOpen(c))
	const stateNow = name => {
		const now = stateOf(s.presence[name], openOf(name).length)
		return s.role ? { ...now, text: now.text.replace('deine', 'eine') } : now
	}

	// Wo der Stift steht: beim Warten an der offenen Frage, sonst an der letzten Karte. Dort bleibt er auch, wenn nichts passiert.
	function penSpot(name) {
		const p = s.presence[name]
		if (stateNow(name).key === 'waits') {
			const open = openOf(name)
			return (open.find(c => c.id === p.card) || open[0]).id
		}
		if (nodes.has(p?.card)) return p.card
		return [...s.cards.values()].filter(c => c.by === name).sort((a, b) => b.ts - a.ts)[0]?.id
	}

	function placePens() {
		const used = new Map()
		for (const [name, p] of Object.entries(s.presence).sort((a, b) => b[1].last - a[1].last)) {
			if (s.actors[name]?.human) continue
			let pen = pens.get(name)
			const state = stateNow(name), at = penSpot(name)
			if (!at && !isHere(state.key)) {
				pen?.el.remove()
				pens.delete(name)
				continue
			}
			if (!pen) {
				const tip = svgEl('svg', { viewBox: '0 0 22 22', width: 24, height: 24, class: 'tip-arrow' })
				tip.innerHTML = '<path d="M2 2l6.5 17 2.6-7.2L18.5 9z" fill="currentColor" stroke="var(--card)" stroke-width="1.5" stroke-linejoin="round"/>'
				const say = h('span.thought')
				const badge = h('span.badge')
				const inner = h('div.pen-in', {}, tip, h('div.pen-box', {}, h('b', {}, badge, name), say))
				pen = { el: h('div.pen', {}, inner), inner, say, badge, text: '' }
				pens.set(name, pen)
				world.append(pen.el)
			}
			paintPen(pen.el, s.actors[name]?.color)
			const busy = isBusy(state.key)
			const fresh = busy && p.thought && since(p.thoughtAt) < (isList() ? 12000 : 120000)
			const r = rects.get(at)
			const n = used.get(at) || 0
			used.set(at, n + 1)
			// Auf jeder Karte spricht nur der zuletzt aktive Agent, die anderen zeigen ihren Namen.
			const text = n ? '' : fresh ? p.thought : state.text
			if (text !== pen.text) {
				pen.text = text
				pen.say.replaceChildren(...(calm.matches || !fresh ? [text] : (text.match(/\S+\s*/g) || []).map((w, i) => h('span.word', { style: { 'animation-delay': `${i * 45}ms` } }, w))))
			}
			if (pen.busy !== busy || pen.color !== s.actors[name]?.color) {
				Object.assign(pen, { busy, color: s.actors[name]?.color })
				pen.badge.replaceChildren(mark(pen.color, busy))
			}
			pen.el.classList.toggle('talks', !n && !!fresh)
			pen.el.classList.toggle('idle', !isHere(state.key))
			pen.x = r ? (n ? r.x + 24 + (n - 1) * 130 : r.x + r.w - 44) : 0
			pen.y = r ? r.y + r.h - 14 : -150
			pen.el.style.transform = isList() ? '' : `translate(${pen.x}px, ${pen.y}px)`
		}
		scalePens(camera.view)
	}
	function scalePens(v) {
		const edge = view.w - insets().r, list = isList(), k = `scale(${1 / v.z})`
		for (const p of pens.values()) {
			p.inner.style.transform = list ? '' : k
			p.el.classList.toggle('flip', p.x * v.z + v.x + 320 > edge)
		}
	}

	function setFollow(on) {
		follow = on
		localStorage.setItem('follow', on ? '1' : '0')
		followBtn.setAttribute('aria-pressed', on)
		tourFollow.classList.toggle('on', on)
		if (!on && film.mode === 'live') film.stop()
	}
	// Mitlaufen bringt einen immer erst zum Stift, auch wenn der Agent gerade nichts macht. Aus geht es nur, wenn man schon dort ist.
	let followed = null
	function toggleFollow() {
		const rank = n => { const k = stateNow(n).key; return isBusy(k) ? 0 : isHere(k) ? 1 : 2 }
		const name = Object.keys(s.presence).filter(n => !s.actors[n]?.human && penSpot(n)).sort((a, b) => rank(a) - rank(b) || s.presence[b].last - s.presence[a].last)[0]
		if (follow && (!name || (followed === penSpot(name) && penInView(name)))) return setFollow(false)
		setFollow(true)
		name ? goToPen(name) : toast(tr('Hier war noch kein Agent. Sobald einer schreibt, fliegt die Ansicht mit.'))
	}
	function penInView(name) {
		if (isList()) return true
		const pen = pens.get(name), f = free(), v = camera.target
		const x = pen.x * v.z + v.x, y = pen.y * v.z + v.y
		return v.z > 0.5 && x > f.x && x < f.x + f.w && y > f.y && y < f.y + f.h
	}
	function goToPen(name) {
		const id = penSpot(name)
		if (!id) return
		showTab('board')
		followed = id
		film.stop()
		full && s.cards.has(id) ? focusOn(id, true) : show(id, true, true)
		const el = pens.get(name)?.el
		if (!el) return
		el.classList.remove('ping')
		el.offsetWidth
		el.classList.add('ping')
	}
	// Mitlaufen stellt jede Neuigkeit hinten an. Die Regie (film.js) zeigt sie nacheinander und lässt Zeit zum Ansehen.
	function followTo(id, name, kind) {
		if (!id || name === s.me || !nodes.has(id)) return
		if (film.mode === 'film') return kind === 'card' && film.add(sceneOf(s.cards.get(id)))
		if (!follow) return
		const c = s.cards.get(id)
		if (!c) return show(id)
		if (kind === 'card') return film.add(sceneOf(c))
		if (kind === 'thought') return film.add({ kind, id, by: name, text: s.presence[name].thought, ask: { think: name }, speaker: speakerOf(name), rev: s.presence[name].thoughtAt })
		// Änderungen und Kommentare: hinschauen, aber nicht noch einmal vorlesen.
		if (film.now?.id !== id) film.add({ kind: 'card', id, by: name, rev: c.rev })
	}

	// ------------------------------------------------------------ Ansicht

	const insets = () => full ? { t: 24, b: film.mode && film.soundOn() ? 152 : 96, l: 16, r: 16 } : { t: 76, b: 84, l: 16, r: document.body.classList.contains('no-side') ? 16 : 372 }
	// Einmal gemessen statt in jedem Bild: Nachfragen zwingt den Browser mitten im Flug zum Rechnen.
	let view = { w: viewport.clientWidth, h: viewport.clientHeight }
	new ResizeObserver(() => { view = { w: viewport.clientWidth, h: viewport.clientHeight }; schedule() }).observe(viewport)
	const free = () => {
		const i = insets()
		return { x: i.l, y: i.t, w: view.w - i.l - i.r, h: view.h - i.t - i.b }
	}

	// Große Bretter: Was weit außerhalb des Bildes liegt, wird nicht gezeichnet. Den Platz behält es.
	let culling = 0
	function cull() {
		culling = 0
		const all = isList() || rects.size < 60
		const v = camera.view, w = view.w, hh = view.h, mx = w * 0.4, my = hh * 0.4
		for (const [id, r] of rects) {
			const x = r.x * v.z + v.x, y = r.y * v.z + v.y
			const off = !all && id !== drag?.id && (x > w + mx || y > hh + my || x + r.w * v.z < -mx || y + r.h * v.z < -my)
			const el = nodes.get(id)
			if (el && el.off !== off) el.classList.toggle('off', el.off = off)
		}
	}

	let wasZ = 0
	function moved(v) {
		const g = 28 * v.z * (v.z < 0.2 ? 4 : v.z < FAR ? 2 : 1)
		dots.style.transform = `translate(${v.x % g - g}px, ${v.y % g - g}px)`
		minimap.draw()
		if (!culling) culling = requestAnimationFrame(cull)
		if (v.z === wasZ) {
			for (const p of pens.values()) p.el.classList.toggle('flip', p.x * v.z + v.x + 320 > view.w - insets().r)
			return
		}
		wasZ = v.z
		dots.style.backgroundSize = `${g}px ${g}px`
		zoomEl.textContent = `${Math.round(v.z * 100)} %`
		// Etwas Spiel, damit die Karten an der Grenze nicht flackern.
		const far = world.classList.contains('far') ? v.z < FAR + 0.04 : v.z < FAR
		world.classList.toggle('far', far)
		// Überschriften bleiben lesbar, auch wenn das Brett klein wird.
		const k = clamp(Math.round(0.6 / v.z * 10) / 10, 1, 2.1)
		if (k !== titles) {
			titles = k
			for (const id of s.sections.keys()) nodes.get(id).style.setProperty('--k', k)
		}
		for (const id of [selected, hovered]) nodes.get(id)?.style.setProperty('--inv', inverse())
		scalePens(v)
	}
	let titles = 1
	const inverse = () => clamp(1 / camera.view.z, 0.6, 2.4)

	// Das Brett lässt sich nicht aus dem Fenster schieben: Ein Streifen bleibt immer sichtbar.
	function limit(v) {
		if (!rects.size) return v
		const b = bounds(), f = free(), keep = 160
		return { z: v.z, x: clamp(v.x, f.x + keep - (b.x + b.w) * v.z, f.x + f.w - keep - b.x * v.z), y: clamp(v.y, f.y + keep - (b.y + b.h) * v.z, f.y + f.h - keep - b.y * v.z) }
	}
	function bounds() {
		const all = [...rects.entries()]
		const x = Math.min(...all.map(([, r]) => r.x)), y = Math.min(...all.map(([id, r]) => r.y - (s.sections.has(id) ? HEAD : 0)))
		return { x, y, w: Math.max(...all.map(([, r]) => r.x + r.w)) - x, h: Math.max(...all.map(([, r]) => r.y + r.h)) - y }
	}
	function viewOf(r, max, min = 0.08, pad = small.matches ? 4 : 24) {
		const f = free()
		const z = clamp(Math.min((f.w - pad * 2) / r.w, (f.h - pad * 2) / r.h), min, max)
		return { z, x: f.x + (f.w - r.w * z) / 2 - r.x * z, y: r.h * z > f.h ? f.y + 16 - r.y * z : f.y + (f.h - r.h * z) / 2 - r.y * z }
	}
	function fit(animate, slow) {
		if (!rects.size || isList()) return
		endFocus()
		const all = bounds()
		if (animate) return camera.flyTo(viewOf(all, 1.1), false, slow)
		// Beim Öffnen: volle Breite, oben beginnen, kurz heranfahren.
		const to = viewOf(all, 1, Math.min(0.75, (free().w - 48) / all.w))
		const f = free(), cx = f.x + f.w / 2, cy = f.y + f.h / 2
		if (calm.matches) return camera.set(to)
		camera.set({ z: to.z * 0.86, x: cx - (cx - to.x) * 0.86, y: cy - (cy - to.y) * 0.86 })
		camera.flyTo(to)
	}
	// toPen: Der Stift steht unten an der Karte. Ist sie zu hoch fürs Fenster, zählt ihr Ende statt ihr Anfang.
	function show(id, force, toPen, slow) {
		if (isList()) return void nodes.get(id)?.scrollIntoView({ block: 'center', behavior: calm.matches ? 'auto' : 'smooth' })
		const r = rects.get(id)
		if (!r) return
		const f = free(), v = camera.target
		let z = Math.min(clamp(v.z, 0.95, 1.2), (f.w - 48) / r.w)
		if (toPen) z = Math.min(z, Math.max(0.6, (f.h - 140) / r.h))
		const l = r.x * v.z + v.x, t = r.y * v.z + v.y
		arrive(id)
		if (!force && v.z > 0.6 && l > f.x && t > f.y && l + r.w * v.z < f.x + f.w && t + r.h * v.z < f.y + f.h) return
		return camera.flyTo({ z, x: f.x + f.w / 2 - (r.x + r.w / 2) * z, y: toPen && r.h * z > f.h - 130 ? f.y + f.h - 110 - (r.y + r.h) * z : r.h * z > f.h - 32 ? f.y + 16 - r.y * z : f.y + f.h / 2 - (r.y + r.h / 2) * z }, false, slow)
	}
	function arrive(id) {
		const el = nodes.get(id)
		if (!el || !s.cards.has(id)) return
		el.classList.remove('arrived')
		el.offsetWidth
		el.classList.add('arrived')
	}
	const centre = () => { const f = free(); return [f.x + f.w / 2, f.y + f.h / 2] }
	const zoomTo = z => { endFocus(); camera.zoomAt(z / camera.target.z, ...centre()) }
	const toWorld = e => {
		const b = viewport.getBoundingClientRect(), v = camera.view
		return { x: (e.clientX - b.left - v.x) / v.z, y: (e.clientY - b.top - v.y) / v.z }
	}

	viewport.addEventListener('wheel', e => {
		if (isList()) return
		e.preventDefault()
		setFollow(false)
		endFocus()
		const unit = e.deltaMode === 1 ? 16 : 1
		const b = viewport.getBoundingClientRect()
		// Mausräder springen in großen Stufen und werden geglättet, Trackpads liefern schon weiche Schritte.
		const coarse = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 50 && !e.deltaX && Number.isInteger(e.deltaY))
		if (e.ctrlKey || e.metaKey) camera.zoomAt(Math.exp(-clamp(e.deltaY * unit, -60, 60) * (coarse ? 0.005 : 0.01)), e.clientX - b.left, e.clientY - b.top, !coarse)
		else {
			const dx = -(e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit, dy = -(e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit
			coarse ? camera.glideBy(dx, dy) : camera.panBy(dx, dy)
		}
	}, { passive: false })

	// ------------------------------------------------------------ Vollbild

	const order = () => {
		const at = new Map([...s.sections.values()].sort(byOrder).map((x, i) => [x.id, i]))
		return [...s.cards.values()].sort((a, b) => (at.get(a.section) ?? 1e6) - (at.get(b.section) ?? 1e6) || byOrder(a, b))
	}
	function setFull(on) {
		if (full === on) return
		film.stop()
		if (on) film.unlock()
		full = on
		document.body.classList.toggle('full', on)
		select(null)
		if (on) {
			const root = document.documentElement
			;(root.requestFullscreen?.({ navigationUI: 'hide' }) || root.webkitRequestFullscreen?.())?.catch?.(() => {})
			wake()
		} else {
			endFocus()
			document.body.classList.remove('quiet')
			if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
			else if (document.webkitFullscreenElement) document.webkitExitFullscreen()
		}
		setList()
		tourLabel()
		if (small.matches) {
			fitted = true
			for (const el of nodes.values()) el.style.transition = 'none'
			layout()
			requestAnimationFrame(() => { for (const el of nodes.values()) el.style.transition = '' })
			if (on) fit(false)
		} else setTimeout(() => film.active || fit(true), 120)
	}
	for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(name, () => { if (full && !document.fullscreenElement && !document.webkitFullscreenElement) setFull(false) })
	addEventListener('resize', () => { if (full && !tour && ready && !film.active) setTimeout(() => full && !tour && !film.active && fit(true), 80) })

	function focusOn(id, toPen, slow) {
		const r = rects.get(id)
		if (!r) return
		if (tour !== id) {
			nodes.get(tour)?.classList.remove('focus')
			tour = id
			nodes.get(id).classList.add('focus')
			world.classList.add('dim')
		}
		tourLabel()
		const f = free()
		const to = viewOf(r, r.w > COL ? 2 : 1.9, 0.2, small.matches ? 4 : Math.min(72, f.w * 0.06))
		// Lange Karten: lieber lesbar und oben beginnen als winzig.
		const z = Math.max(to.z, Math.min(0.9, (f.w - 16) / r.w))
		const now = camera.target
		const y = toPen && r.h * z > f.h ? f.y + f.h - 60 - (r.y + r.h) * z : r.h * z > f.h ? f.y + 8 - r.y * z : f.y + (f.h - r.h * z) / 2 - r.y * z
		const next = { z, x: f.x + (f.w - r.w * z) / 2 - r.x * z, y }
		if (Math.abs(now.x - next.x) + Math.abs(now.y - next.y) > 1 || Math.abs(now.z - z) > 0.002) return camera.flyTo(next, false, slow)
	}
	function endFocus() {
		if (!tour) return
		nodes.get(tour)?.classList.remove('focus')
		tour = null
		world.classList.remove('dim')
		tourLabel()
	}
	let shown = -1
	function step(d) {
		if (film.active) return film.go(d), wake()
		setFollow(false)
		const list = order()
		if (!list.length) return
		const i = tour ? list.findIndex(c => c.id === tour) : shown
		const next = tour ? i + d : clamp(i, 0, list.length - 1)
		if (next < 0 || next >= list.length) return fit(true)
		shown = next
		focusOn(list[next].id)
		wake()
	}
	function tourLabel() {
		const list = order(), i = list.findIndex(c => c.id === tour)
		const x = i >= 0 && s.sections.get(list[i].section)
		if (film.active) {
			const x = film.now, { at, total } = film.place, left = total - at - 1
			tourText.replaceChildren(h('b', {}, x && labelOf(x) || s.board.title || ''), h('span', {}, film.paused ? tr('Pause') : film.mode === 'live' ? (left > 0 ? tr('live, noch {n} dahinter', { n: left }) : 'live') : tr('{at} von {total}', { at: at + 1, total })))
			return stageBar.style.setProperty('--p', film.mode === 'film' && total ? (at + 1) / total : 0)
		}
		tourText.replaceChildren(h('b', {}, i < 0 ? s.board.title || '' : x ? x.title : tr('Frei auf dem Brett')), h('span', {}, i < 0 ? plural(list.length, '1 Karte', '{n} Karten') : tr('{at} von {total}', { at: i + 1, total: list.length })))
		stageBar.style.setProperty('--p', list.length && i >= 0 ? (i + 1) / list.length : 0)
	}
	let sleep = 0
	function wake() {
		document.body.classList.remove('quiet')
		clearTimeout(sleep)
		if (full) sleep = setTimeout(() => { if (full && !stageBar.matches(':hover, :focus-within') && !document.querySelector('dialog[open]')) document.body.classList.add('quiet') }, 2600)
	}
	addEventListener('pointermove', () => full && wake())
	addEventListener('pointerdown', () => { if (full) { wake(); film.unlock() } })

	// ------------------------------------------------------------ Film

	// Das ganze Brett als Video: erst der Überblick, dann Karte für Karte in Leserichtung, am Ende wieder der Überblick.
	const labelOf = x => x.kind === 'intro' || x.kind === 'end' ? s.board.title : s.cards.get(x.id)?.title || tr('Notiz')
	const speakerOf = name => Object.keys(s.actors).filter(n => !s.actors[n].human).indexOf(name)
	const sceneOf = c => ({ kind: 'card', id: c.id, by: c.by, ask: { card: c.id }, speaker: speakerOf(c.by), rev: c.rev })
	let followAfter = false
	function startFilm() {
		const list = order()
		if (!list.length) return toast(tr('Hier gibt es noch nichts zu sehen'))
		if (!full) setFull(true)
		const from = tour ? list.findIndex(c => c.id === tour) + 1 : 0
		followAfter = follow
		setFollow(false)
		select(null)
		let section = null
		const scenes = list.map(c => {
			const chapter = c.section !== section && s.sections.get(c.section)?.title
			section = c.section
			return { ...sceneOf(c), chapter }
		})
		film.play([{ kind: 'intro', ask: { intro: 1 }, speaker: 0, rev: s.board.title }, ...scenes, { kind: 'end' }], from)
		wake()
	}
	function showScene(x) {
		const slow = { speed: film.speed() }
		clearTimeout(chapterEl.timer)
		chapterEl.hidden = !x.chapter
		if (x.chapter) {
			chapterEl.textContent = x.chapter
			chapterEl.timer = setTimeout(() => { chapterEl.hidden = true }, 4200)
		}
		if (x.kind === 'intro' || x.kind === 'end') return fit(true, slow)
		if (x.kind === 'card' && x.ask && film.mode === 'film' && !calm.matches) nodes.get(x.id).media?.play?.()
		return full ? focusOn(x.id, false, slow) : show(x.id, false, false, slow)
	}
	// Karten, die höher sind als das Bild, ziehen langsam vorbei, solange die Szene steht.
	function settleScene(x, ms) {
		const r = rects.get(x.id)
		if (!r || !full || x.kind === 'thought') return
		const f = free(), v = camera.target, over = r.h * v.z - f.h
		if (over > 24) camera.flyTo({ ...v, y: f.y + f.h - 8 - (r.y + r.h) * v.z }, false, { ms: clamp(ms * 0.85, 1200, 24000) })
	}
	// Sekunden, um eine Szene in Ruhe anzusehen: rund 240 Wörter in der Minute, Grafiken brauchen extra Zeit.
	function reading(x) {
		if (x.kind === 'intro') return 2.5
		if (x.kind === 'end') return 2.5
		if (x.kind === 'thought') return clamp(1.5 + x.text.split(/\s+/).length / 3, 2.5, 8)
		const c = s.cards.get(x.id), el = nodes.get(x.id)
		if (!c || !el) return 0
		const count = e => e?.textContent.trim().split(/\s+/).length || 0
		const n = count(el) - count(el.querySelector('.gist'))
		return clamp(1.5 + n / 4 + (c.kind === 'mock' ? 5 : VISUAL.includes(c.kind) ? 3 : 0), 3, 16)
	}
	function filmChanged() {
		const on = film.active && !film.paused
		playBtn.replaceChildren(icon(on ? 'pause' : 'play'))
		playBtn.title = on ? tr('Anhalten (Leertaste)') : film.active ? tr('Weiter (Leertaste)') : tr('Film abspielen (Z)')
		playBtn.setAttribute('aria-label', playBtn.title)
		speedIn.value = film.speed()
		speedOut.textContent = `${film.speed().toFixed(1).replace('.', ',')}×`
		soundBtn.hidden = !film.voices.length
		soundBtn.replaceChildren(icon(film.soundOn() ? 'volume-2' : 'volume-x'))
		document.body.classList.toggle('film', film.active)
		tourLabel()
	}
	function filmStopped(was, ended) {
		chapterEl.hidden = true
		filmChanged()
		if (was !== 'film') return
		if (ended) fit(true)
		if (ended && followAfter) setFollow(true)
	}
	function setSpeed(v) {
		film.set('speed', clamp(Math.round(v * 10) / 10, SPEED.min, SPEED.max))
	}
	function voiceDialog() {
		film.unlock()
		const radio = (value, label, on, change) => h('label', {}, h('input', { type: 'radio', name: 'voice', value, checked: on, onchange: change }), h('span', {}, label))
		dialog(tr('Stimme'),
			h('div.picks', {}, radio('', tr('Ohne Ton'), !film.soundOn(), () => film.set('sound', '0')),
				film.voices.map(v => radio(v.id, v.name, film.soundOn() && film.voice() === v.id, () => attempt(async () => {
					film.set('voice', v.id)
					film.set('sound', '1')
					await film.sample(v.id)
				})))),
			h('p.small', {}, tr('Antippen zum Anhören. Arbeiten mehrere Agents mit, bekommt jeder weitere eine eigene Stimme.'))).classList.add('film-set')
	}

	// ------------------------------------------------------------ Ziehen

	const fingers = new Map()
	let press = null, pinch = null
	const busyTarget = t => t.closest('button, a, textarea, input, iframe, form, summary, .arrow, .plot-area') || (x => x && x.scrollWidth > x.clientWidth + 1)(t.closest('.sheet-scroll'))

	viewport.addEventListener('pointerover', e => {
		const id = e.target.closest('.card')?.dataset.id || null
		if (id === hovered) return
		hovered = id
		if (id) nodes.get(id)?.style.setProperty('--inv', inverse())
	})
	viewport.addEventListener('pointerdown', e => {
		if (isList() || e.button > 1) return
		fingers.set(e.pointerId, e)
		camera.stop()
		if (fingers.size === 2) {
			press = null
			endDrag(true)
			const [a, b] = [...fingers.values()]
			pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
			return
		}
		if (busyTarget(e.target) && e.button === 0 && !full) return
		if (full && e.target.closest('button, a, textarea, input, iframe')) return
		if (e.button === 1) e.preventDefault()
		const card = e.target.closest('.card'), head = e.target.closest('.section > header, .section > .intro')
		const id = e.button === 0 ? (card?.dataset.id || head?.parentElement.dataset.id) : null
		if (editing && editing === id) return
		press = { id, type: card ? 'card' : 'section', x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, t: performance.now(), vx: 0, vy: 0, start: performance.now(), pointer: e.pointerId, touch: e.pointerType === 'touch' }
	})
	addEventListener('pointermove', e => {
		if (fingers.has(e.pointerId)) fingers.set(e.pointerId, e)
		if (pinch && fingers.size === 2) {
			const [a, b] = [...fingers.values()]
			const box = viewport.getBoundingClientRect()
			const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2
			setFollow(false)
			endFocus()
			camera.panBy(x - pinch.x, y - pinch.y)
			camera.zoomAt(d / pinch.d, x - box.left, y - box.top, true)
			pinch = { d, x, y }
			return
		}
		if (connecting) aim(e)
		if (!press || e.pointerId !== press.pointer) return
		// Außerhalb des Fensters losgelassen: Das meldet nicht jeder Browser.
		if (e.pointerType === 'mouse' && !e.buttons) return up(e)
		const dx = e.clientX - press.x, dy = e.clientY - press.y
		if (!press.moved && Math.hypot(dx, dy) < 5) return
		if (!press.moved) {
			press.moved = true
			viewport.setPointerCapture(press.pointer)
			setFollow(false)
			// Mit dem Finger verschiebt man das Brett, Karten erst nach dem Antippen.
			if (!full && press.id && (!press.touch || selected === press.id || press.type === 'section') && !connecting && press.id !== 'draft' && ours(s.cards.get(press.id) || s.sections.get(press.id))) {
				const r = rects.get(press.id)
				drag = { type: press.type, id: press.id, x: r.x, y: r.y, from: { ...r }, tilt: 0 }
				nodes.get(press.id).classList.add('dragging')
				world.classList.add('holding')
			} else viewport.classList.add('panning')
		}
		const now = performance.now(), dt = Math.max(1, now - press.t)
		const mx = e.clientX - press.lx, my = e.clientY - press.ly
		press.vx = press.vx * 0.6 + mx / dt * 0.4
		press.vy = press.vy * 0.6 + my / dt * 0.4
		Object.assign(press, { lx: e.clientX, ly: e.clientY, t: now })
		if (!drag) return camera.panBy(mx, my)
		const z = camera.view.z
		drag.x = drag.from.x + dx / z
		drag.y = drag.from.y + dy / z
		if (drag.type === 'card') {
			drag.tilt = clamp(press.vx * 3, -4, 4)
			if (!calm.matches) nodes.get(drag.id).style.rotate = `${drag.tilt}deg`
			const p = toWorld(e), over = sectionAt(p)
			for (const x of s.sections.keys()) nodes.get(x).classList.toggle('over', x === over)
			drag.target = over ? { section: over, order: orderAt(over, p) } : { section: null, x: drag.x, y: drag.y }
		}
		schedule()
	})
	const up = e => {
		fingers.delete(e.pointerId)
		if (fingers.size < 2) pinch = null
		if (!press || e.pointerId !== press.pointer) return
		const p = press
		press = null
		viewport.classList.remove('panning')
		if (drag) return endDrag(e.type === 'pointercancel')
		if (p.moved) {
			const dx = e.clientX - p.x, dy = e.clientY - p.y
			// Im Vollbild blättert ein Wisch weiter.
			if (full && tour && p.touch && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.8 && performance.now() - p.start < 600) return step(dx < 0 ? 1 : -1)
			if (tour) endFocus()
			if (performance.now() - p.t < 60) camera.fling(p.vx, p.vy)
			return
		}
		if (full) return p.type === 'card' && p.id ? (shown = order().findIndex(c => c.id === p.id), focusOn(p.id)) : endFocus()
		if (connecting && p.type === 'card' && p.id) return finishConnect(p.id)
		select(p.type === 'card' ? p.id : null)
		// Von weit weg führt ein Klick zur Karte hin, dort ist sie lesbar und bedienbar.
		if (p.type === 'card' && p.id && p.id !== 'draft' && world.classList.contains('far')) show(p.id, true)
	}
	addEventListener('pointerup', up)
	addEventListener('pointercancel', up)
	world.addEventListener('click', e => {
		if (isList() && !busyTarget(e.target)) {
			const id = e.target.closest('.card')?.dataset.id
			select(id === selected ? null : id)
		}
	})

	const sectionAt = p => [...s.sections.keys()].reverse().find(id => {
		const r = rects.get(id)
		return r && p.x > r.x && p.x < r.x + r.w && p.y > r.y - HEAD / 2 && p.y < r.y + r.h
	})
	// Einsortieren vor der ersten Karte, deren Mitte unter bzw. rechts vom Zeiger liegt.
	function orderAt(target, at) {
		const rest = [...s.cards.values()].filter(c => c.section === target && c.id !== drag.id).sort(byOrder)
		let i = rest.findIndex(c => {
			const r = rects.get(c.id)
			return r && at.y < r.y + r.h && (at.y < r.y || (r.w > COL ? at.y < r.y + r.h / 2 : at.x < r.x + r.w && at.y < r.y + r.h / 2))
		})
		if (i < 0) i = rest.length
		const lo = rest[i - 1]?.order, hi = rest[i]?.order
		return lo === undefined && hi === undefined ? 1 : lo === undefined ? hi - 1 : hi === undefined ? lo + 1 : (lo + hi) / 2
	}

	function endDrag(cancel) {
		if (!drag) return
		const d = drag
		const el = nodes.get(d.id)
		el?.classList.remove('dragging')
		el?.style.removeProperty('rotate')
		world.classList.remove('holding')
		for (const x of s.sections.keys()) nodes.get(x).classList.remove('over')
		drag = null
		if (cancel || !el) return schedule()
		if (d.type === 'section') {
			const at = { x: Math.round(d.x), y: Math.round(d.y) }
			Object.assign(s.sections.get(d.id), at)
			schedule()
			return attempt(() => api(url(`/sections/${d.id}`), 'PATCH', at))
		}
		const t = d.target
		const change = t?.section ? { section: t.section, order: t.order } : { section: null, x: Math.round(d.x), y: Math.round(d.y) }
		Object.assign(s.cards.get(d.id), t?.section ? { ...change, x: null, y: null } : change)
		schedule()
		attempt(() => api(url(`/cards/${d.id}`), 'PATCH', change))
	}

	// ------------------------------------------------------------ Bilder von dir

	// Riesige Handyfotos vorher verkleinern: lädt schneller und bleibt scharf genug.
	async function shrink(file) {
		if (file.type === 'image/gif' || file.size < 1.5e6) return file
		const bmp = await createImageBitmap(file).catch(() => null)
		if (!bmp) return file
		const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height))
		const c = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) })
		c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
		return new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', 0.88))
	}
	async function addImages(list, at) {
		if (!can('write')) return
		const pictures = list.filter(f => f.type.startsWith('image/'))
		if (!pictures.length) return toast(tr('Das ist kein Bild'))
		const p = at || (() => { const [x, y] = centre(), b = viewport.getBoundingClientRect(); return toWorld({ clientX: b.left + x, clientY: b.top + y }) })()
		const section = isList() ? [...s.sections.values()].sort(byOrder).at(-1)?.id : sectionAt(p)
		for (const [i, f] of pictures.entries()) await attempt(async () => {
			const q = new URLSearchParams(section ? { section } : { x: Math.round(p.x - 150 + i * 32), y: Math.round(p.y - 60 + i * 32) })
			if (!section) q.set('wide', 'false')
			const blob = await shrink(f)
			const res = await fetch(url(`/images?${q}`), { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob })
			const out = await res.json().catch(() => ({ error: tr('Das Bild kam nicht an') }))
			if (!res.ok) throw new Error(out.error)
			setTimeout(() => show(out.id), 200)
		})
	}
	addEventListener('paste', e => {
		if (document.querySelector('dialog[open]') || e.target.closest?.('input, textarea, [contenteditable]')) return
		const list = [...(e.clipboardData?.files || [])]
		const text = e.clipboardData?.getData('text/plain') || ''
		if (!list.length && can('write') && looksLikeTable(text)) {
			const data = tableOf(text, tr('Eingefügte Tabelle'))
			if (!data) return
			e.preventDefault()
			return newTable(data)
		}
		if (!list.length) return
		e.preventDefault()
		addImages(list)
	})
	let over = 0
	addEventListener('dragover', e => {
		if (!e.dataTransfer?.types.includes('Files')) return
		e.preventDefault()
		if (!can('write')) return
		dropEl.hidden = false
		clearTimeout(over)
		over = setTimeout(() => { dropEl.hidden = true }, 200)
	})
	addEventListener('drop', e => {
		if (!e.dataTransfer?.files.length) return
		e.preventDefault()
		dropEl.hidden = true
		const files = [...e.dataTransfer.files], at = isList() ? null : toWorld(e)
		// CSV- und TSV-Dateien werden Tabellen, alles andere Bilder.
		for (const f of files.filter(f => /\.(csv|tsv|txt)$/i.test(f.name) || /^text\/(csv|tab-separated-values)/.test(f.type))) {
			if (!can('write')) break
			attempt(async () => {
				if (f.size > 1024 * 1024) throw new Error(tr('„{name}“ ist zu groß für eine Tabelle (höchstens 1 MB)', { name: f.name }))
				const data = tableOf(await f.text(), f.name.replace(/\.[^.]+$/, '').slice(0, 200))
				if (!data) throw new Error(tr('In „{name}“ steht keine Tabelle', { name: f.name }))
				await newTable(data, at)
			})
		}
		const pictures = files.filter(f => !/\.(csv|tsv|txt)$/i.test(f.name) && !/^text\//.test(f.type))
		if (pictures.length) addImages(pictures, at)
	})

	// ------------------------------------------------------------ Aktionen

	function select(id) {
		if (selected) nodes.get(selected)?.classList.remove('selected')
		selected = id || null
		if (!selected) return
		nodes.get(selected)?.classList.add('selected')
		nodes.get(selected)?.style.setProperty('--inv', inverse())
	}

	let asked = null
	function nextOpen() {
		const list = order().filter(isOpen)
		if (!list.length) return
		const c = list[(list.findIndex(c => c.id === asked) + 1) % list.length]
		asked = c.id
		showTab('board')
		setFollow(false)
		select(c.id)
		show(c.id, true)
	}

	viewport.addEventListener('dblclick', e => {
		if (isList() || full || busyTarget(e.target)) return
		const id = e.target.closest('.card')?.dataset.id
		if (id && e.target.closest('.sheet')) return enlarge(s.cards.get(id))
		if (id) return id !== 'draft' && ours(s.cards.get(id)) && edit(id)
		const p = toWorld(e)
		const section = sectionAt(p)
		startDraft(section ? { section } : { x: Math.round(p.x - 20), y: Math.round(p.y - 20) })
	})

	function startDraft(where) {
		if (!can('write')) return
		if (draft) return nodes.get('draft').querySelector('textarea').focus()
		if (!where) {
			const first = [...s.sections.values()].sort(byOrder)
			const b = viewport.getBoundingClientRect(), [x, y] = centre()
			const p = toWorld({ clientX: b.left + x, clientY: b.top + y })
			where = isList() ? (first.length ? { section: first.at(-1).id } : { x: 0, y: 0 }) : { x: Math.round(p.x - 150), y: Math.round(p.y - 80) }
		}
		showTab('board')
		draft = { id: 'draft', type: 'card', kind: 'note', section: null, x: null, y: null, ...where, order: 1e9, ts: Date.now() }
		const el = h('article.card.kind-note.human.editing', { 'data-id': 'draft', style: penStyle(-1) })
		const stop = () => {
			draft = null
			drop('draft')
			schedule()
		}
		el.append(form({ text: '' }, 'note', async v => {
			const { section, x, y } = draft
			await api(url('/cards'), 'POST', { kind: 'note', text: v.text, ...(section ? { section } : { x, y }) })
			stop()
		}, stop))
		nodes.set('draft', el)
		world.append(el)
		sizes.observe(el)
		layout()
		if (isList()) el.scrollIntoView({ block: 'center' })
		else show('draft')
		el.querySelector('textarea').focus({ preventScroll: true })
	}

	function form(values, kind, save, cancel) {
		const fields = {}
		const area = (name, label, rows) => {
			fields[name] = h(`textarea${name === 'text' ? '' : '.mono'}`, { rows, 'aria-label': label, placeholder: label, value: values[name] || '', oninput: e => { grow(e.target); schedule() } })
			return fields[name]
		}
		const go = () => attempt(() => save(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value]))))
		if (kind !== 'note') fields.title = h('input', { 'aria-label': tr('Titel'), placeholder: tr('Titel'), value: values.title || '', maxlength: 200 })
		return h('form.edit', {
			onsubmit: e => { e.preventDefault(); go() },
			onkeydown: e => {
				if (e.key === 'Escape') { e.stopPropagation(); cancel() }
				if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (kind === 'note' && !e.shiftKey && !e.isComposing))) { e.preventDefault(); go() }
			},
		}, fields.title, area('text', kind === 'note' ? tr('Was denkst du?') : tr('Text'), kind === 'note' ? 3 : 4),
		kind === 'diagram' && area('mermaid', tr('Mermaid-Code'), 8), kind === 'mock' && area('html', 'HTML', 8), kind === 'svg' && area('svg', 'SVG', 8),
		h('footer', {}, h('button.btn', { type: 'button', onclick: cancel }, tr('Abbrechen')), h('button.btn.primary', {}, tr('Speichern'))))
	}

	function edit(id) {
		if (editing) return
		const c = s.cards.get(id), el = nodes.get(id)
		const stop = () => {
			editing = null
			el.classList.remove('editing')
			const now = s.cards.get(id)
			if (now) drawCard(el, now)
			schedule()
		}
		editing = id
		el.classList.add('editing')
		el.media = null
		el.replaceChildren(form(c, c.kind, async v => {
			await api(url(`/cards/${id}`), 'PATCH', v)
			stop()
		}, stop))
		el.querySelectorAll('textarea').forEach(grow)
		el.querySelector('input, textarea').focus()
		schedule()
	}

	const remove = (what, id, text) => attempt(async () => {
		const { removed } = await api(url(`/${what}/${id}`), 'DELETE')
		toast(text, { label: tr('Rückgängig'), run: () => attempt(() => api(url('/restore'), 'POST', { ids: removed })) })
	})

	function nameDialog(title, x, save) {
		const name = h('input', { id: 'sec-title', required: true, maxlength: 120, value: x.title || '', autocomplete: 'off', placeholder: tr('Zum Beispiel: Login') })
		const text = h('input', { id: 'sec-text', maxlength: 1000, value: x.text || '', autocomplete: 'off' })
		const d = dialog(title, h('form', { onsubmit: e => { e.preventDefault(); attempt(async () => { await save({ title: name.value, text: text.value }); d.close() }) } },
			h('label', { for: 'sec-title' }, tr('Name')), name, h('label', { for: 'sec-text' }, tr('Worum geht es hier? (darf leer bleiben)')), text,
			h('footer', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, tr('Abbrechen')), h('button.btn.primary', {}, tr('Speichern')))))
		name.focus()
	}
	function newSection() {
		nameDialog(tr('Neuer Bereich'), {}, async v => {
			const { id } = await api(url('/sections'), 'POST', v)
			setTimeout(() => show(id), 150)
		})
	}
	const renameSection = x => nameDialog(tr('Bereich ändern'), x, v => api(url(`/sections/${x.id}`), 'PATCH', v))

	const aimLine = svgEl('path', { class: 'line aim', 'marker-end': 'url(#tip)' })
	function aim(e) {
		const a = rects.get(connecting), p = toWorld(e)
		if (a) aimLine.setAttribute('d', route(a, { x: p.x, y: p.y, w: 1, h: 1 }).d)
	}
	function startConnect(id) {
		connecting = id
		select(id)
		aimLine.removeAttribute('d')
		arrows.append(aimLine)
		document.body.classList.add('connecting')
		modeEl.hidden = false
		modeEl.replaceChildren(tr('Klick die Karte an, auf die der Pfeil zeigen soll'), h('button.btn', { type: 'button', onclick: stopConnect }, tr('Abbrechen')))
	}
	function stopConnect() {
		connecting = null
		aimLine.remove()
		document.body.classList.remove('connecting')
		modeEl.hidden = true
	}
	function finishConnect(to) {
		const from = connecting
		stopConnect()
		if (from !== to) attempt(() => api(url('/links'), 'POST', { from, to }))
	}

	function tidy() {
		// Bereiche der Reihe nach in die jeweils kürzeste Spur.
		const lanes = {}, height = [0, 0, 0]
		for (const x of [...s.sections.values()].sort(byOrder)) {
			const l = height.indexOf(Math.min(...height))
			lanes[x.id] = l
			height[l] += (rects.get(x.id)?.h || 0) + HEAD + 32
		}
		attempt(async () => {
			await api(url('/tidy'), 'POST', { lanes })
			setTimeout(() => fit(true), 200)
		})
	}

	function editBoard() {
		if (!s.owner) return
		const title = h('input', { id: 'eb-title', required: true, maxlength: 120, value: s.board.title })
		const goal = h('textarea', { id: 'eb-goal', rows: 6, maxlength: 4000, value: s.board.goal })
		const d = dialog(tr('Brett ändern'), h('form', { onsubmit: e => { e.preventDefault(); attempt(async () => { await api(url(''), 'PATCH', { title: title.value, goal: goal.value }); d.close() }) } },
			h('label', { for: 'eb-title' }, tr('Titel')), title, h('label', { for: 'eb-goal' }, tr('Worum geht es?')), h('p.hint', {}, tr('Das liest dein Agent als Auftrag')), goal,
			h('footer', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, tr('Abbrechen')), h('button.btn.primary', {}, tr('Speichern')))))
	}

	// ------------------------------------------------------------ Suche und Stand

	function find() {
		openSearch({ board: boardId, everywhere: s.owner, go: id => { setFollow(false); showTab('board'); full ? focusOn(id) : (select(id), show(id, true)) }, local: words => order().map(c => {
			const title = c.title || plain(c.text).slice(0, 80) || tr('Bild')
			const rest = [c.text, ...(c.options || []).flatMap(o => [o.title, o.text]), ...(c.steps || []).map(x => x.text), ...c.comments.map(k => k.text)].filter(Boolean).join('\n')
			const all = t => words.every(w => t.toLowerCase().includes(w))
			return all(`${title}\n${rest}`) && { board: boardId, card: c.id, by: c.by, title, line: rest.split('\n').find(l => words.some(w => l.toLowerCase().includes(w))) || '', rank: all(title) ? 0 : 1 }
		}).filter(Boolean).sort((a, b) => a.rank - b.rank) })
	}
	onSearchKey(find)

	// Nach einer Antwort direkt zur nächsten offenen Frage.
	function offerNext(id) {
		const left = order().filter(c => isOpen(c) && c.id !== id)
		if (left.length) toast(plural(left.length, 'Noch eine Frage ist offen', 'Noch {n} Fragen sind offen'), { label: tr('Zur nächsten'), run: nextOpen })
	}

	// Das Wichtigste vom Brett auf einen Blick.
	function stand() {
		const cards = order()
		const todo = cards.filter(c => c.kind === 'steps').flatMap(c => c.steps.filter(x => x.status !== 'done').map(x => ({ id: c.id, title: x.text, text: [x.status === 'doing' && tr('läuft'), x.when].filter(Boolean).join(', ') || c.title })))
		return [
			[tr('Offene Fragen'), cards.filter(isOpen).map(c => ({ id: c.id, title: c.title, text: c.kind === 'options' ? c.options.map(o => o.title).join(tr(' oder ')) : plain(c.text) }))],
			[tr('Entschieden'), cards.filter(c => c.kind === 'options' && c.decided != null).map(c => ({ id: c.id, title: c.options[c.decided].title, text: c.title }))],
			[tr('Beantwortet'), cards.filter(c => c.kind === 'question' && c.answered).map(c => ({ id: c.id, title: plain(c.comments.findLast(k => s.actors[k.by]?.human)?.text || ''), text: c.title }))],
			[tr('Zu tun'), todo],
		].filter(([, list]) => list.length)
	}
	function standDialog() {
		const groups = stand()
		const asText = () => [`# ${s.board.title}`, ...groups.flatMap(([name, list]) => ['', `## ${name}`, '', ...list.map(x => `- ${name === tr('Zu tun') ? '[ ] ' : ''}**${x.title}**${x.text ? ` (${x.text})` : ''}`)])].join('\n') + '\n'
		const whole = async () => (await fetch(url('/text'))).text()
		const d = dialog(tr('Stand'), groups.length ? groups.map(([name, list]) => [h('h3', {}, `${name} (${list.length})`), h('ul', {}, list.map(x => h('li', {}, h('button', { type: 'button', onclick: () => { d.close(); showTab('board'); setFollow(false); full ? focusOn(x.id) : (select(x.id), show(x.id, true)) } }, h('b', {}, x.title), x.text && h('span', {}, x.text)))))]).flat()
			: h('p.nothing', {}, tr('Hier stehen offene Fragen, Entscheidungen und Aufgaben, sobald es welche gibt.')),
		h('footer', {},
			h('button.btn', { type: 'button', onclick: () => attempt(async () => {
				const a = h('a', { href: URL.createObjectURL(new Blob([await whole()], { type: 'text/markdown' })), download: `${s.board.title.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.md` })
				a.click()
				setTimeout(() => URL.revokeObjectURL(a.href), 5000)
			}) }, icon('download'), tr('Ganzes Brett als Datei')),
			groups.length > 0 && h('button.btn.primary', { type: 'button', onclick: async () => { await copy(asText()); toast(tr('Stand kopiert')) } }, icon('copy'), tr('Stand kopieren'))))
		d.classList.add('stand')
	}

	// ------------------------------------------------------------ Bescheid geben

	// Liegt der Tab im Hintergrund, zählt der Titel mit. Auf Wunsch meldet sich auch das System.
	const canNotify = 'Notification' in window && !small.matches
	const wantsNotify = () => canNotify && Notification.permission === 'granted' && localStorage.getItem('notify') === '1'
	let missed = 0
	function toggleNotify() {
		if (wantsNotify()) { localStorage.setItem('notify', '0'); return drawNotify() }
		Notification.requestPermission().then(p => {
			localStorage.setItem('notify', p === 'granted' ? '1' : '0')
			toast(p === 'granted' ? tr('Du bekommst Bescheid, wenn ein Agent dich braucht') : tr('Dein Browser blockiert Mitteilungen für diese Seite'))
			drawNotify()
		})
	}
	function drawNotify() {
		notifyBtn.hidden = !canNotify || !!s.role
		notifyBtn.setAttribute('aria-pressed', wantsNotify())
		notifyBtn.replaceChildren(icon('bell'), wantsNotify() ? tr('Mitteilungen sind an') : tr('Bescheid geben, wenn ich gebraucht werde'))
	}
	function alertFor(e) {
		if (e.human || !document.hidden) return
		const asks = !s.role && e.type === 'card' && ['question', 'options'].includes(e.kind)
		if (!asks && e.type !== 'done' && e.type !== 'say') return
		missed++
		header()
		if (!wantsNotify()) return
		try {
			const n = new Notification(tr(asks ? '{name} fragt dich etwas' : e.type === 'done' ? '{name} ist fertig' : 'Nachricht von {name}', { name: e.by }), { body: (asks ? e.title : plain(e.text)) || s.board.title, icon: '/icon.png', tag: boardId })
			n.onclick = () => { focus(); n.close(); if (asks) { setFollow(false); select(e.card); show(e.card, true) } }
		} catch {}
	}
	document.addEventListener('visibilitychange', () => { if (!document.hidden && missed) { missed = 0; header() } })
	drawNotify()

	const invite = () => tr('Lass uns auf dem Bierdeckel brainstormen. Öffne den Link mit curl, die Anleitung steht drin:\n{link}', { link: s.link })
	function linkRow() {
		const field = h('input.mono', { readonly: true, value: s.link, 'aria-label': tr('Link'), onfocus: e => e.target.select() })
		return h('div', {}, h('div.copy-row', {}, field, h('button.btn.primary', { type: 'button', onclick: async () => { await copy(s.link); toast(tr('Link kopiert')) } }, icon('copy'), tr('Kopieren'))),
			h('button.text-btn', { type: 'button', onclick: async () => { await copy(invite()); toast(tr('Nachricht mit Link kopiert')) } }, tr('Als fertige Nachricht kopieren')))
	}
	// Teilen: oben der volle Link für die eigenen Agents, darunter je ein eigener Link pro Person mit Rechten und Ablauf.
	const ROLES = { view: [tr('Ansehen'), tr('Liest alles und schaut den Film, kann nichts schreiben.')], talk: [tr('Mitreden'), tr('Kann dazu kommentieren, abstimmen und Nachrichten schreiben.')], work: [tr('Mitarbeiten'), tr('Kann dazu Karten anlegen, aber nur eigene ändern und löschen.')] }
	const TIMES = [['1', tr('1 Tag')], ['7', tr('1 Woche')], ['30', tr('30 Tage')], ['', tr('Unbegrenzt')]]
	const daysOf = v => v === '' ? null : Number(v)
	function shareDialog() {
		const d = dialog(tr('Teilen'),
			h('h3', {}, s.role ? tr('Für deinen Agent') : tr('Für deine Agents')),
			h('p', {}, s.role ? tr('Dein Agent bekommt damit dieselben Rechte wie du.') : tr('Voller Zugriff auf dieses Brett: auch fremde Karten ändern und löschen. Nicht an andere weitergeben.')), linkRow(),
			s.owner && h('button.text-btn', { type: 'button', onclick: () => attempt(async () => {
				s.link = (await api(url('/key'), 'POST')).link
				d.close()
				shareDialog()
				toast(tr('Neuer Link. Der alte geht nicht mehr.'))
			}) }, tr('Neuen Link erzeugen, der alte gilt dann nicht mehr')))
		d.classList.add('share')
		if (s.owner) guestLinks(d.firstChild)
		if (s.owner) d.firstChild.append(publicSection())
	}
	// Öffentlich: Jeder mit der Adresse schaut zu, ohne Konto. Wer mitreden oder mitarbeiten darf, gibt sich dafür einen Namen.
	function publicSection() {
		const box = h('div')
		const address = `${location.origin}/b/${boardId}`
		const PICKS = [[false, tr('Nur Eingeladene')], ['view', tr('Jeder: ansehen')], ['talk', tr('Jeder: mitreden')], ['work', tr('Jeder: mitarbeiten')]]
		const HINTS = {
			false: tr('Nur du und die Leute, die du oben einlädst, sehen das Brett.'),
			view: tr('Jeder mit dieser Adresse kann das Brett ansehen und den Film abspielen, ohne Konto. Schreiben können nur Leute, die du oben einlädst.'),
			talk: tr('Jeder mit dieser Adresse kann zuschauen. Wer einen Namen angibt, kann auch kommentieren, abstimmen und Nachrichten schreiben.'),
			work: tr('Jeder mit dieser Adresse kann zuschauen. Wer einen Namen angibt, kann auch Karten anlegen und seine eigenen ändern.'),
		}
		const now = () => s.board.public || false
		const draw = () => box.replaceChildren(
			h('h3', {}, tr('Öffentlich')),
			h('div.picks', { role: 'radiogroup', 'aria-label': tr('Öffentlich') }, PICKS.map(([v, label]) => h('label', {}, h('input', {
				type: 'radio', name: 'public', value: String(v), checked: now() === v,
				onchange: () => attempt(async () => {
					await api(url(''), 'PATCH', { public: v })
					s.board.public = v
					toast(v ? tr('Das Brett ist jetzt öffentlich') : tr('Das Brett ist wieder privat'))
				}).then(draw),
			}), h('span', {}, label)))),
			h('p.hint', {}, HINTS[now()], now() ? ` ${tr('Suchmaschinen nehmen es nicht auf.')}` : ''),
			now() && now() !== 'view' && h('p.hint', {}, tr('Wer mitmacht, steht oben unter „Wer Zugang hat“. Dort kannst du einzelne ändern oder entfernen.')),
			now() && h('div.copy-row', {}, h('input.mono', { readonly: true, value: address, 'aria-label': tr('Öffentliche Adresse'), onfocus: e => e.target.select() }),
				h('button.btn.primary', { type: 'button', onclick: async () => { await copy(address); toast(tr('Adresse kopiert')) } }, icon('copy'), tr('Kopieren'))))
		draw()
		return box
	}
	// Besuch auf einem öffentlichen Brett, das Mitmachen erlaubt.
	function drawJoin() {
		joinBtn.hidden = !(s.visitor && ['talk', 'work'].includes(s.board?.public))
	}
	function joinDialog() {
		const name = h('input', { id: 'join-name', maxlength: 30, required: true, autocomplete: 'nickname', placeholder: tr('Zum Beispiel: Max') })
		dialog(tr('Mitmachen'), h('form', { onsubmit: e => { e.preventDefault(); attempt(async () => {
			await api(url('/join'), 'POST', { name: name.value })
			location.reload()
		}) } },
			h('p', {}, s.board.public === 'work' ? tr('Du kannst dann Karten anlegen, kommentieren und abstimmen. Ändern und löschen kannst du nur deine eigenen Sachen.') : tr('Du kannst dann kommentieren, abstimmen und Nachrichten schreiben.')),
			h('p.hint', {}, tr('{host} sieht deinen Namen und kann dir die Rechte jederzeit wieder nehmen. Dieser Browser merkt sich dich.', { host: s.host })),
			h('label', { for: 'join-name' }, tr('Dein Name')), name,
			h('footer', {}, h('button.btn.primary', {}, tr('Mitmachen')))))
		name.focus()
	}
	function guestLinks(box) {
		const rows = h('ul.guests')
		const value = el => el.querySelector('input:checked').value
		const picks = (group, start, hint) => h('div.picks', { role: 'radiogroup', 'aria-label': tr('Rechte') }, Object.entries(ROLES).map(([id, [label, text]]) => h('label', {}, h('input', { type: 'radio', name: group, value: id, checked: id === start, onchange: () => { hint.textContent = text } }), h('span', {}, label))))
		// Personen mit Konto: suchen, Rechte wählen, einladen. Sie sehen das Brett dann in ihrer Übersicht.
		const found = h('ul.people')
		const personWhat = h('p.hint', {}, ROLES.talk[1])
		const personRoles = picks('person-role', 'talk', personWhat)
		let looking
		const person = h('input', { type: 'search', id: 'person', placeholder: tr('@name oder Name suchen'), autocomplete: 'off', spellcheck: false, 'aria-label': tr('Person suchen'), oninput: () => { clearTimeout(looking); looking = setTimeout(look, 150) } })
		async function look() {
			const text = person.value.trim()
			if (!text) return found.replaceChildren()
			const out = await api(`/api/users?q=${encodeURIComponent(text)}`).catch(() => null)
			if (!out || person.value.trim() !== text) return
			found.replaceChildren(...(out.users.length ? out.users.map(u => h('li', {}, h('button.person', { type: 'button', onclick: () => invite(u) }, h('b', {}, `@${u.handle}`), h('span', {}, u.name), h('span.add', {}, icon('plus'), tr('Einladen')))))
				: [h('li.none', {}, tr('Niemand mit diesem Namen'))]))
		}
		const invite = u => attempt(async () => {
			await api(url('/shares'), 'POST', { user: u.id, role: value(personRoles), days: null })
			toast(tr({ view: '@{handle} kann jetzt zuschauen', talk: '@{handle} kann jetzt mitreden', work: '@{handle} kann jetzt mitarbeiten' }[value(personRoles)], { handle: u.handle }))
			person.value = ''
			found.replaceChildren()
			draw()
		})
		const name = h('input', { id: 'guest-name', maxlength: 30, required: true, autocomplete: 'off', placeholder: tr('Zum Beispiel: Max') })
		const what = h('p.hint', {}, ROLES.talk[1])
		const roles = picks('role', 'talk', what)
		const times = h('div.picks', { role: 'radiogroup', 'aria-label': tr('Gilt') }, TIMES.map(([v, label]) => h('label', {}, h('input', { type: 'radio', name: 'days', value: v, checked: v === '7' }), h('span', {}, label))))
		const left = x => {
			if (!x.expires) return tr('Unbegrenzt')
			const t = x.expires - Date.now()
			return t <= 0 ? tr('Abgelaufen') : t < 3600000 ? tr('Unter 1 Std') : t < 2 * 86400000 ? tr('{n} Std', { n: Math.round(t / 3600000) }) : tr('{n} Tage', { n: Math.round(t / 86400000) })
		}
		const label = x => x.user ? `@${x.user.handle}` : x.name
		const change = (x, data) => attempt(async () => { await api(url(`/shares/${x.id}`), 'PATCH', data); toast(tr('Zugang von {name} geändert', { name: label(x) })) }).then(draw)
		const accessHead = h('h3', {}, tr('Wer Zugang hat'))
		async function draw() {
			const out = await attempt(() => api(url('/shares')))
			if (!out) return
			rows.hidden = accessHead.hidden = !out.shares.length
			rows.replaceChildren(...out.shares.map(x => h(`li${x.ended || x.user?.blocked ? '.ended' : ''}`, {},
				h('div.guest-name', {}, h('b', {}, label(x)), h('small', {}, [x.open ? tr('über die öffentliche Adresse') : x.user ? x.name : tr('Link'), x.user?.blocked ? tr('Konto gesperrt') : x.ended ? tr('abgelaufen') : x.seen ? tr('zuletzt da {when}', { when: ago(x.seen) }) : tr('war noch nicht da')].join(' · '))),
				h('select', { 'aria-label': tr('Rechte von {name}', { name: label(x) }), onchange: e => change(x, { role: e.target.value }) }, Object.entries(ROLES).map(([id, [text]]) => h('option', { value: id, selected: id === x.role }, text))),
				h('select', { 'aria-label': tr('Ablauf von {name}', { name: label(x) }), onchange: e => change(x, { days: daysOf(e.target.value) }) }, h('option', { value: 'now', selected: true, disabled: true }, left(x)), TIMES.map(([v, text]) => h('option', { value: v }, v ? tr('{text} ab jetzt', { text }) : text))),
				x.link && iconButton('copy', tr('Link von {name} kopieren', { name: label(x) }), async () => { await copy(x.link); toast(tr('Link für {name} kopiert', { name: label(x) })) }),
				iconButton('trash-2', tr('{name} entfernen', { name: label(x) }), () => attempt(async () => { await api(url(`/shares/${x.id}`), 'DELETE'); toast(tr('{name} hat keinen Zugang mehr', { name: label(x) })) }).then(draw)))))
		}
		box.append(
			h('h3', {}, tr('Personen mit Konto')), h('p', {}, tr('Such nach dem @Namen. Wer eingeladen ist, findet das Brett in der eigenen Übersicht.')),
			h('p.label', {}, tr('Rechte')), personRoles, personWhat, person, found,
			accessHead, rows,
			h('h3', {}, tr('Link für jemanden ohne Konto')), h('p', {}, tr('Jede Person bekommt einen eigenen Link. Du kannst ihn jederzeit ändern oder sperren.')),
			h('form', { onsubmit: e => { e.preventDefault(); attempt(async () => {
				const x = await api(url('/shares'), 'POST', { name: name.value, role: value(roles), days: daysOf(value(times)) })
				await copy(x.link)
				toast(tr('Link für {name} kopiert', { name: x.name }))
				name.value = ''
				draw()
			}) } },
			h('label', { for: 'guest-name' }, tr('Name')), name, h('p.label', {}, tr('Rechte')), roles, what, h('p.label', {}, tr('Gilt')), times,
			h('footer', {}, h('button.btn.primary', {}, icon('link'), tr('Link erzeugen und kopieren')))))
		draw()
	}
	function drawStart() {
		if (s.role) return emptyEl.append(h('h2', {}, tr('Hier ist noch nichts')), h('p', {}, tr('Sobald jemand etwas aufs Brett legt, siehst du es hier live.')))
		emptyEl.append(h('h2', {}, tr('Gib deinem Agent diesen Link')), h('p', {}, tr('Sobald er ihn öffnet, siehst du hier live, was er denkt.')), linkRow(), h('p.hint', {}, tr('Du kannst auch selbst anfangen: doppelt aufs Brett klicken oder ein Bild reinziehen.')))
	}

	addEventListener('keydown', e => {
		// Manche Browser schließen das Fenster, bevor die Taste hier ankommt. Esc soll dann nicht auch noch den Film beenden.
		if (document.querySelector('dialog[open]') || (e.key === 'Escape' && performance.now() - (dialog.closed || -1e3) < 150)) return
		if (e.key === 'Escape') {
			if (connecting) return stopConnect()
			if (film.mode === 'film') return film.stop()
			if (full) return setFull(false)
			select(null)
		}
		if (e.target.closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return
		if (full && e.key === ' ' && film.active && !e.target.closest('button')) { e.preventDefault(); film.toggle(); wake() }
		else if (full && [' ', 'ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key) && !e.target.closest('button')) { e.preventDefault(); step(1) }
		else if (full && ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); step(-1) }
		else if (e.key === 'v') setFull(!full)
		else if (e.key === 'f') fit(true)
		else if (e.key === 's') standDialog()
		else if (e.key === 'z') film.active ? film.toggle() : startFilm()
		else if (full && (e.key === '+' || e.key === '-')) { setSpeed(film.speed() + (e.key === '+' ? 0.1 : -0.1)); wake() }
		else if (e.key === 't' && film.voices.length) voiceDialog()
		else if (e.key === 'm' && film.voices.length) film.set('sound', film.soundOn() ? '0' : '1')
		else if (e.key === 'n' && !full) { e.preventDefault(); startDraft() }
		else if (e.key === 'Enter' && !full && e.target.classList?.contains('card')) connecting ? finishConnect(e.target.dataset.id) : select(e.target.dataset.id)
	})

	// ------------------------------------------------------------ Kopf und Verlauf

	let agentsLine = ''
	function header() {
		titleEl.textContent = s.board.title || ''
		document.title = `${missed ? `(${missed}) ` : ''}${s.board.title} · Bierdeckel`
		const agents = Object.entries(s.actors).filter(([, a]) => !a.human)
		const states = agents.map(([name, a]) => ({ name, color: a.color, ...stateNow(name) }))
		const shown = states.filter(a => isHere(a.key) || since(s.presence[a.name]?.last || 0) < 43200000)
		// Nur neu bauen, wenn sich etwas ändert: Sonst verliert der Knopf unter der Maus seinen Zustand.
		const line = JSON.stringify(shown)
		if (line !== agentsLine) {
			agentsLine = line
			agentsEl.replaceChildren(...shown.map(a => h(`button.agent${isHere(a.key) ? '' : '.idle'}`, { type: 'button', style: penOf(a.name), title: tr('Zu {name} fliegen', { name: a.name }), onclick: () => { setFollow(true); goToPen(a.name) } }, mark(a.color, isBusy(a.key)), h('b', {}, a.name), h('span', {}, a.text))))
			agentsEl.classList.toggle('many', shown.length > 1)
		}
		const open = [...s.cards.values()].filter(isOpen).length
		waitingBtn.hidden = !open || !!s.role
		waitingBtn.replaceChildren(h('b', {}, String(open)), h('span', {}, open === 1 ? tr('wartet auf dich') : tr('warten auf dich')))
		listenEl.textContent = whoListens(states)
		// Am Handy gibt es die Namen oben nicht, dort steht der Stand am Reiter.
		const first = states.find(a => a.key === 'waits') || states.find(a => isHere(a.key))
		tabs.lastElementChild.textContent = first ? tr({ works: '{name} arbeitet', reads: '{name} liest', waits: '{name} wartet', listens: '{name} hört zu' }[first.key], { name: first.name }) : 'Live'
		if (full) tourLabel()
	}

	// Über dem Schreibfeld: wer liest mit, worauf wartet er, und was tun, wenn keiner da ist.
	function whoListens(states) {
		const here = states.filter(a => isHere(a.key))
		if (here.length && s.role) return here.map(a => tr('{name} {state}.', { name: a.name, state: a.text })).join(' ')
		if (here.length) return here.map(a => {
			if (a.key === 'listens') return tr('{name} hört zu. Es ist nichts offen, schreib einfach.', { name: a.name })
			if (a.key !== 'waits') return tr(a.key === 'works' ? '{name} {state} und liest dich danach.' : '{name} {state}.', { name: a.name, state: a.text })
			const open = openOf(a.name)
			return tr(open.length === 1 ? '{name} wartet auf deine Antwort: „{title}“' : '{name} wartet auf {n} Antworten, zuerst: „{title}“', { name: a.name, n: open.length, title: open[0].title })
		}).join(' ')
		const last = states.filter(a => a.key !== 'away').sort((a, b) => s.presence[b.name].last - s.presence[a.name].last)[0]
		if (!last) return tr('Noch kein Agent auf dem Brett')
		if (s.role) return tr('{name} {state}.', { name: last.name, state: last.text })
		return tr(last.key === 'done' ? '{name} ist fertig und liest nicht mehr mit. Soll es weitergehen, gib im Chat Bescheid.' : '{name} hört gerade nicht zu ({state}). Schreib hier, und wenn nichts kommt, gib im Chat Bescheid.', { name: last.name, state: last.text })
	}

	let lastEvent = null
	function drawFeed() {
		lastEvent = null
		feed.replaceChildren(...s.events.map(feedItem).filter(Boolean))
		pinned = true
		feed.scrollTop = feed.scrollHeight
	}
	let pinned = true
	feed.addEventListener('scroll', () => { pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80 })
	new ResizeObserver(() => { if (pinned) feed.scrollTop = feed.scrollHeight }).observe(feed)
	function addEvent(e) {
		s.events.push(e)
		const el = feedItem(e)
		if (!el) return
		const low = pinned
		feed.append(el)
		if (!calm.matches) el.classList.add('fresh')
		while (feed.children.length > 400) feed.firstChild.remove()
		if (low || e.by === s.me) feed.scrollTo({ top: feed.scrollHeight, behavior: calm.matches ? 'auto' : 'smooth' })
	}

	function feedItem(e) {
		const t = '{t}'
		const verb = {
			think: null, say: null, done: 'ist fertig',
			card: { question: `fragt: ${t}`, options: `stellt zur Wahl: ${t}`, image: ['Bild', 'Image'].includes(e.title) ? 'zeigt ein Bild' : `zeigt ${t}`, svg: `zeichnet ${t}`, diagram: `zeichnet ${t}`, mindmap: `zeichnet ${t}`, mock: `entwirft ${t}`, table: `legt die Tabelle ${t} an` }[e.kind] || `schreibt ${t}`,
			check: `hakt ab in ${t}`, edit: `ändert ${t}`, delete: `löscht ${t}`, restore: `holt ${t} zurück`, section: `legt den Bereich ${t} an`,
			comment: `zu ${t}`, vote: e.value > 0 ? `ist für ${t}` : e.value < 0 ? `ist gegen ${t}` : `nimmt die Stimme zu ${t} zurück`,
			decide: e.option === null ? `macht ${t} wieder auf` : `entscheidet ${t}`, link: `verbindet ${t}`, board: 'ändert Titel oder Auftrag',
		}[e.type]
		if (verb === undefined) return null
		const name = e.by === s.me ? tr('Du') : e.by
		const du = { hakt: 'hakst', schreibt: 'schreibst', fragt: 'fragst', stellt: 'stellst', zeigt: 'zeigst', zeichnet: 'zeichnest', entwirft: 'entwirfst', ändert: 'änderst', löscht: 'löschst', holt: 'holst', legt: 'legst', ist: 'bist', nimmt: 'nimmst', macht: 'machst', entscheidet: 'entscheidest', verbindet: 'verbindest' }
		const line = verb && tr(e.by === s.me ? verb.replace(/^\S+?(?=:|\s)/, w => du[w] || w) : verb, { t: e.title ? tr('„{title}“', { title: e.title }) : '' }).trim()
		const text = ['think', 'say', 'comment', 'decide', 'done', 'check'].includes(e.type) ? e.text : ''
		// Wer eine Tabelle füllt, ändert sie zwanzigmal hintereinander. Im Verlauf steht das einmal.
		if (e.type === 'edit' && lastEvent && ['card', 'edit'].includes(lastEvent.type) && lastEvent.by === e.by && lastEvent.card === e.card && e.ts - lastEvent.ts < 600000) {
			lastEvent = e
			return null
		}
		// Beiträge desselben Agents kurz nacheinander gehören zusammen.
		const same = lastEvent && lastEvent.by === e.by && e.ts - lastEvent.ts < 180000
		lastEvent = e
		const color = e.human ? -1 : s.actors[e.by]?.color
		return h(`li.ev-${e.type}${same ? '.same' : ''}`, { style: penStyle(color) },
			same ? h('i') : mark(color),
			h('div', {},
				!same && h('p.ev-head', {}, h('b', {}, name), h('time', { title: new Date(e.ts).toLocaleString(LOCALE) }, clock(e.ts))),
				line && (e.card && e.type !== 'delete' ? h('a.ev-line', { href: `#${e.card}`, onclick: x => { x.preventDefault(); showTab('board'); setFollow(false); select(s.cards.has(e.card) ? e.card : null); show(e.card, true) } }, line) : h('p.ev-line', {}, line)),
				text && (['say', 'comment', 'done'].includes(e.type) ? markdown(text) : h('p.ev-text', {}, text))))
	}
}
