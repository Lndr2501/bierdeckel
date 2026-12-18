// Suche über alle Bretter (⌘K oder Strg K). Karten des offenen Bretts kommen sofort, der Rest vom Server.
import { h, icon, api, dialog } from './util.js'
import { t as tr } from './i18n.js'

const cut = t => (t || '').replace(/[*_`>#|]+/g, ' ').replace(/\s+/g, ' ').trim()
function marked(text, words) {
	const out = h('span')
	const re = new RegExp(`(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig')
	cut(text).split(re).forEach((t, i) => out.append(i % 2 ? h('mark', {}, t) : t))
	return out
}

// local(words) liefert Treffer des offenen Brettes, go(id) fliegt dorthin.
export function openSearch({ board, local = () => [], go, everywhere = true } = {}) {
	if (document.querySelector('dialog[open]')) return
	let hits = [], at = 0, run = 0
	const list = h('ul.hits', { role: 'listbox' })
	const input = h('input', { type: 'text', enterkeyhint: 'go', placeholder: everywhere ? tr('In allen Brettern suchen') : tr('Auf diesem Brett suchen'), 'aria-label': tr('Suchen'), autocomplete: 'off', spellcheck: false, oninput: find, onkeydown: e => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(hits.length, 1); paint() }
		if (e.key === 'Enter' && hits[at]) { e.preventDefault(); open(hits[at]) }
	} })
	const d = dialog(tr('Suche'), h('div.search-field', {}, icon('search'), input), list)
	d.classList.add('search')
	input.focus()

	const words = () => input.value.toLowerCase().split(/\s+/).filter(Boolean)
	function open(x) {
		d.close()
		if (x.board === board && x.card) go(x.card)
		else if (x.board !== board) location.href = `/b/${x.board}${x.card ? `#${x.card}` : ''}`
	}
	function draw(w) {
		list.replaceChildren(...hits.map(x => h('li', {}, h('a', { role: 'option', href: `/b/${x.board}${x.card ? `#${x.card}` : ''}`, onclick: e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); open(x) } },
			h('b', {}, marked(x.title, w)), h('small', {}, x.card ? [x.board === board ? null : `${x.boardTitle}${x.line ? ': ' : ''}`, x.line && marked(x.line, w), !x.line && x.board === board && tr('von {name}', { name: x.by })] : tr('Ganzes Brett'))))),
		...(w.length && !hits.length ? [h('li.none', {}, tr('Nichts gefunden'))] : []))
		paint()
	}
	function paint() {
		list.querySelectorAll('a').forEach((a, i) => { a.setAttribute('aria-selected', i === at); if (i === at) a.scrollIntoView({ block: 'nearest' }) })
	}
	async function find() {
		const w = words(), n = ++run
		at = 0
		hits = w.length ? local(w) : []
		if (!everywhere || !w.length) return draw(w)
		if (hits.length) draw(w)
		await new Promise(r => setTimeout(r, 120))
		if (n !== run) return
		const more = await api(`/api/search?q=${encodeURIComponent(input.value.trim())}`).catch(() => null)
		if (n !== run) return
		hits = [...hits, ...(more?.hits || []).filter(x => x.board !== board)]
		draw(w)
	}
}
export function onSearchKey(open) {
	addEventListener('keydown', e => {
		const keys = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k', slash = e.key === '/' && !e.target.closest('input, textarea') && !e.metaKey && !e.ctrlKey
		if (keys || slash) { e.preventDefault(); open() }
	})
}
