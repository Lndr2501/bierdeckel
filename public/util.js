import { icons } from './icons.js'
import { marked } from './vendor/marked.esm.js'
import DOMPurify from './vendor/purify.es.mjs'
import { t, lang, LOCALE } from './i18n.js'

// h('div.klasse', {title: 'x', onclick: fn}, kinder…)
export function h(tag, props, ...kids) {
	const [name, ...classes] = tag.split('.')
	const el = document.createElement(name || 'div')
	if (classes.length) el.className = classes.join(' ')
	for (const [k, v] of Object.entries(props || {})) {
		if (v === undefined || v === null || v === false) continue
		if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
		else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x)
		else if (k === 'value') el.value = v
		else el.setAttribute(k, v === true ? '' : v)
	}
	el.append(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false))
	return el
}

export function icon(name) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
	for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
	svg.innerHTML = icons[name]
	return svg
}

export const iconButton = (name, label, onclick, cls = '') => h(`button.icon-btn${cls}`, { type: 'button', title: label, 'aria-label': label, onclick }, icon(name))

marked.use({ gfm: true, breaks: true })
DOMPurify.addHook('afterSanitizeAttributes', n => {
	if (n.tagName === 'A') {
		n.setAttribute('target', '_blank')
		n.setAttribute('rel', 'noopener noreferrer')
	}
})
export function markdown(text) {
	const el = h('div.md', { 'data-write': true })
	el.innerHTML = DOMPurify.sanitize(marked.parse(text || ''), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style', 'class', 'id'] })
	return el
}

export async function api(path, method = 'GET', data) {
	// Fehlermeldungen kommen in der Sprache der Oberfläche. Ohne diese Angabe antwortet der Server englisch, wie für Agents.
	const res = await fetch(path, { method, headers: { 'Accept-Language': lang, ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined })
	const out = await res.json().catch(() => ({ error: t('Der Server antwortet nicht richtig ({status})', { status: res.status }) }))
	if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status, ended: out.ended })
	return out
}

export function ago(ts) {
	const s = (Date.now() - ts) / 1000
	if (s < 45) return t('gerade eben')
	if (s < 3600) return t('vor {n} Min', { n: Math.max(1, Math.round(s / 60)) })
	const d = new Date(ts)
	if (d.toDateString() === new Date().toDateString()) return clock(ts)
	return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
}
export const clock = ts => new Date(ts).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })

export async function copy(text) {
	try {
		await navigator.clipboard.writeText(text)
	} catch {
		const area = h('textarea', { value: text, style: { position: 'fixed', opacity: 0 } })
		;(document.querySelector('dialog[open]') || document.body).append(area)
		area.select()
		document.execCommand('copy')
		area.remove()
	}
}

let toastEl
export function toast(text, action) {
	toastEl?.remove()
	const el = toastEl = h('div.toast', { role: 'status' }, text, action && h('button', { type: 'button', onclick: () => { el.remove(); action.run() } }, action.label))
	// Ein offenes Fenster liegt über allem, dann gehört die Meldung hinein.
	;(document.querySelector('dialog[open]') || document.body).append(el)
	setTimeout(() => el.remove(), action ? 8000 : 3500)
}

// Führt eine Aktion aus und zeigt Fehler an, statt sie zu verschlucken.
export async function attempt(fn) {
	try {
		return await fn()
	} catch (e) {
		toast(e instanceof TypeError ? t('Keine Verbindung zum Server') : e.message)
		return null
	}
}

export function dialog(title, ...content) {
	const el = h('dialog', { onclose: () => { dialog.closed = performance.now(); el.remove() }, onclick: e => { if (e.target === el) el.close() } },
		h('div.dialog-box', {}, h('header', {}, h('h2', {}, title), iconButton('x', t('Schließen'), () => el.close())), ...content))
	document.body.append(el)
	el.showModal()
	return el
}

// Jeder Agent hat eine Farbe und eine Form. Die Form ist sein Magnet auf jeder Karte.
const human = c => c === -1 || c === undefined
export const penStyle = c => human(c) ? { '--who': 'var(--ink)', '--mark': 'var(--ink)' } : { '--who': `var(--pen-${c})`, '--mark': `var(--mark-${c})` }
const SHAPES = [
	'<circle cx="10" cy="10" r="8"/>',
	'<rect x="3.2" y="3.2" width="13.6" height="13.6" rx="3" transform="rotate(45 10 10)"/>',
	'<path d="M8.3 3.2a2 2 0 0 1 3.4 0l6 10.8a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3z"/>',
	'<path d="M9 1.900a2 2 0 0 1 2 0l5.500 3.200a2 2 0 0 1 1 1.700v6.400a2 2 0 0 1-1 1.700L11 18.100a2 2 0 0 1-2 0l-5.500-3.200a2 2 0 0 1-1-1.700V6.800a2 2 0 0 1 1-1.700z"/>',
	'<path d="M10 1.500a4 4 0 0 1 4 4.500 4 4 0 0 1 0 8 4 4 0 0 1-8 0 4 4 0 0 1 0-8 4 4 0 0 1 4-4.500z"/>',
	'<path d="M4 2h6a8 8 0 1 1-8 8V4a2 2 0 0 1 2-2z"/>',
]
export function mark(color, busy) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
	svg.setAttribute('viewBox', '0 0 20 20')
	svg.setAttribute('aria-hidden', 'true')
	svg.setAttribute('class', `magnet${busy ? ' busy' : ''}`)
	svg.innerHTML = human(color) ? '<circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="4"/>' : `<g fill="currentColor">${SHAPES[color % SHAPES.length]}</g>`
	return svg
}

// Hell und dunkel: erst die eigene Wahl, sonst das System.
const system = matchMedia('(prefers-color-scheme: dark)')
const themeListeners = new Set()
let theme = null
try { theme = localStorage.getItem('theme') } catch {}
export const isDark = () => theme ? theme === 'dark' : system.matches
const applyTheme = () => {
	document.documentElement.dataset.theme = isDark() ? 'dark' : 'light'
	themeListeners.forEach(f => f())
}
applyTheme()
export const onTheme = f => themeListeners.add(f)
system.addEventListener('change', () => theme || applyTheme())
export function toggleTheme() {
	theme = isDark() ? 'light' : 'dark'
	try { localStorage.setItem('theme', theme) } catch {}
	const go = () => applyTheme()
	document.startViewTransition ? document.startViewTransition(go) : go()
}
export function themeButton() {
	const b = iconButton(isDark() ? 'sun' : 'moon', t('Hell oder dunkel'), toggleTheme)
	onTheme(() => b.replaceChildren(icon(isDark() ? 'sun' : 'moon')))
	return b
}
// Fertige Farbe zu einer CSS-Variable, für alles, was light-dark() nicht versteht.
const probe = document.createElement('i')
const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
export function cssColor(name) {
	probe.style.cssText = `display:none;color:var(${name})`
	document.body.append(probe)
	const c = getComputedStyle(probe).color
	probe.remove()
	// Über ein Pixel, weil color-mix() sonst in einer Schreibweise ankommt, die Mermaid nicht kennt.
	pixel.clearRect(0, 0, 1, 1)
	pixel.fillStyle = c
	pixel.fillRect(0, 0, 1, 1)
	const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data
	return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})`
}

export const paintPen = (el, c) => { for (const [k, v] of Object.entries(penStyle(c))) el.style.setProperty(k, v) }

// Die Uhr des Geräts kann falsch gehen, die Zeiten kommen vom Server.
let skew = 0
export const syncClock = now => { if (now) skew = now - Date.now() }
export const since = ts => Date.now() + skew - ts

// Was ein Agent gerade macht. Nur Nachweisbares: Wer sich nicht mehr rührt, „arbeitet“ auch nicht.
// asks ist die Zahl seiner Fragen, die noch offen sind.
const HOLD = { think: 180000, read: 120000, act: 60000, say: 20000 }
export function stateOf(p, asks = 0) {
	if (!p?.last) return { key: 'away', text: t('noch nicht da') }
	const quiet = since(p.last)
	if (p.doing === 'done') return { key: 'done', text: t('ist fertig') }
	// Wer nebenbei zuhört und trotzdem schreibt, arbeitet.
	const ears = p.listening > 0 && !(['think', 'act'].includes(p.doing) && quiet < 20000)
	if (ears || (p.doing === 'pause' && quiet < 45000)) return asks ? { key: 'waits', text: asks === 1 ? t('wartet auf deine Antwort') : t('wartet auf {n} Antworten', { n: asks }) } : { key: 'listens', text: t('hört zu') }
	if (quiet < (HOLD[p.doing] || 0)) return p.doing === 'read' ? { key: 'reads', text: p.heard ? t('liest deine Antwort') : t('liest mit') } : { key: 'works', text: t('arbeitet') }
	return { key: 'quiet', text: quiet < 90000 ? t('macht gerade nichts') : quiet < 3600000 ? t('still seit {n} Min', { n: Math.round(quiet / 60000) }) : t('zuletzt {when}', { when: ago(p.last) }) }
}
export const isBusy = key => key === 'works' || key === 'reads'
export const isHere = key => isBusy(key) || key === 'waits' || key === 'listens'
