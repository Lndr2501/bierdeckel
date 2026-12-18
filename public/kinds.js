// Was in einer Karte steckt: Optionen, Schritte, Diagramme, Balken, Mindmaps, Zeichnungen, Bilder, Entwürfe.
// Jede Funktion liefert ein Element. Hat es .update(c), ändert sich nur der Stand, ohne neu zu zeichnen.
// Hat es .play(), läuft beim Ankommen einer neuen Karte eine Zeichen-Bewegung.
import { h, icon, markdown, isDark, cssColor } from './util.js'
import DOMPurify from './vendor/purify.es.mjs'
import { tableCard, tableEditor } from './table.js'
import { t as tr, LOCALE } from './i18n.js'

const NS = 'http://www.w3.org/2000/svg'
const SERIES = 6
const series = i => i < SERIES ? `var(--c${i + 1})` : 'var(--ink-3)'
const fmt = v => v.toLocaleString(LOCALE, { maximumFractionDigits: 2 })
const FONT = '"Instrument Sans", system-ui, sans-serif'

export function s(tag, props = {}, ...kids) {
	const el = document.createElementNS(NS, tag)
	for (const [k, v] of Object.entries(props)) {
		if (v === undefined || v === null || v === false) continue
		if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
		else el.setAttribute(k, v)
	}
	el.append(...kids.flat(2).filter(k => k !== null && k !== undefined && k !== false))
	return el
}

const ruler = document.createElement('canvas').getContext('2d')
function textWidth(text, size, weight = 400) {
	ruler.font = `${weight} ${size}px ${FONT}`
	return ruler.measureText(text).width
}
function wrap(text, size, weight, max) {
	const lines = ['']
	for (const word of text.split(/\s+/)) {
		const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word
		if (textWidth(next, size, weight) > max && lines.at(-1)) lines.push(word)
		else lines[lines.length - 1] = next
	}
	return lines
}

export const KINDS = {
	options(c, ctx) {
		const tiles = c.options.map((o, i) => {
			const pick = ctx.owner && h('button.btn.pick', { type: 'button', onclick: () => ctx.post(`/cards/${c.id}/decide`, { option: tiles[i].classList.contains('chosen') ? null : i }) })
			return h(`section.option${o.recommended ? '.best' : ''}`, {},
				h('h4', { 'data-write': true }, o.title),
				o.recommended && h('p.advice', {}, tr('Tipp von {name}', { name: ctx.name(c.by) })),
				o.text && markdown(o.text),
				(o.pros.length || o.cons.length) ? h('ul.points', {}, o.pros.map(p => h('li', {}, icon('plus'), h('span', { 'data-write': true }, p))), o.cons.map(p => h('li.con', {}, icon('minus'), h('span', { 'data-write': true }, p)))) : null,
				h('span.fill'), pick || h('p.advice.taken', {}, tr('Entschieden')))
		})
		const el = h(`div.options.n${Math.min(tiles.length, 4)}`, {}, tiles)
		el.update = c => {
			el.classList.toggle('settled', c.decided != null)
			tiles.forEach((t, i) => {
				const mine = c.decided === i
				t.classList.toggle('chosen', mine)
				const b = t.querySelector('.pick')
				if (b) {
					b.setAttribute('aria-pressed', mine)
					b.title = mine ? tr('Noch einmal klicken nimmt die Entscheidung zurück') : ''
					b.replaceChildren(...(mine ? [icon('check'), tr('Entschieden')] : [c.decided == null ? tr('Das nehmen wir') : tr('Doch das hier')]))
				}
			})
		}
		return el
	},

	steps(c, ctx) {
		const label = { open: tr('offen'), doing: tr('läuft'), done: tr('fertig') }
		const bar = h('i'), count = h('span')
		let now = c.steps
		// Ein Klick irgendwo in die Zeile hakt ab, noch einer macht sie wieder auf.
		const rows = c.steps.map((x, i) => h('li', {}, h('button', { type: 'button', disabled: !ctx.own(c), onclick: () => {
			const next = now[i].status === 'done' ? 'open' : 'done'
			ctx.patch(c.id, { steps: now.map((y, j) => j === i ? { ...y, status: next } : y) })
		} }, h('i.tick', {}, icon('check')), h('span.step', {}, x.when && h('small', {}, x.when), h('span', { 'data-write': true }, x.text)))))
		const el = h('div', {}, h('div.progress', {}, h('div', {}, bar), count), h('ol.steps', {}, rows))
		el.update = c => {
			now = c.steps
			const done = now.filter(x => x.status === 'done').length
			bar.style.transform = `scaleX(${done / now.length})`
			count.textContent = tr('{done} von {all}', { done, all: now.length })
			rows.forEach((r, i) => {
				r.className = now[i].status
				const b = r.firstChild
				b.title = b.disabled ? '' : now[i].status === 'done' ? tr('Wieder aufmachen') : tr('Abhaken')
				b.setAttribute('aria-pressed', now[i].status === 'done')
				b.setAttribute('aria-label', `${now[i].text}: ${label[now[i].status]}`)
			})
		}
		return el
	},

	stats(c) {
		const values = c.stats.map(x => h('b', {}, x.value))
		const el = h('dl.stats', {}, c.stats.map((x, i) => h('div', {}, h('dt', {}, x.label), h('dd', {}, values[i], x.note && h('small', {}, x.note)))))
		// Zahlen zählen beim Ankommen hoch.
		el.play = () => c.stats.forEach((x, i) => {
			const m = x.value.match(/^(\D*)(\d[\d.]*)(,\d+)?(.*)$/s)
			if (!m) return
			const end = Number(m[2].replaceAll('.', '') + (m[3] || '').replace(',', '.')), digits = m[3] ? m[3].length - 1 : 0
			const group = m[2].includes('.')
			const t0 = performance.now()
			const tick = t => {
				const k = Math.min(1, Math.max(0, (t - t0) / 1100)), e = 1 - (1 - k) ** 4
				values[i].textContent = k === 1 ? x.value : m[1] + (end * e).toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: group }) + m[4]
				if (k < 1) requestAnimationFrame(tick)
			}
			requestAnimationFrame(tick)
		})
		return el
	},

	chart: c => chart(c),
	table: (c, ctx) => ctx.large ? tableEditor(c, ctx) : tableCard(c, ctx),
	matrix: c => matrix(c),
	mindmap: c => mindmap(c),

	svg(c) {
		const host = h('div.drawing', { role: 'img', 'aria-label': c.title })
		const root = host.attachShadow({ mode: 'open' })
		const clean = DOMPurify.sanitize(c.svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'], FORBID_TAGS: ['a', 'image', 'foreignObject'] })
		// Eigene Welt: Stile der Zeichnung bleiben in der Karte, Farben des Bretts kommen als Variablen hinein.
		root.innerHTML = `<style>:host{display:block;contain:content}svg{display:block;width:100%;height:auto;max-height:100%;font-family:${FONT.replaceAll('"', "'")}}.draw{stroke-dasharray:1;stroke-dashoffset:1;animation:draw var(--t) cubic-bezier(.5,0,.2,1) var(--d) forwards}.show{opacity:0;animation:show .5s ease-out var(--d) forwards}@keyframes draw{to{stroke-dashoffset:0}}@keyframes show{to{opacity:1}}</style>${clean}`
		const svg = root.querySelector('svg')
		if (svg) {
			svg.removeAttribute('width')
			svg.removeAttribute('height')
		}
		host.play = () => {
			if (!svg) return
			const parts = [...svg.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect,text')].filter(p => !p.closest('defs,marker,clipPath,mask,pattern,symbol') && !p.getAnimations().length)
			const step = Math.min(90, 2200 / Math.max(parts.length, 1))
			parts.forEach((p, i) => {
				const css = getComputedStyle(p)
				const line = p.tagName !== 'text' && css.stroke !== 'none' && (css.fill === 'none' || css.fill === 'rgba(0, 0, 0, 0)') && css.strokeDasharray === 'none'
				const old = p.getAttribute('style')
				p.style.setProperty('--d', `${Math.round(i * step)}ms`)
				p.style.setProperty('--t', '900ms')
				if (line) p.setAttribute('pathLength', 1)
				p.classList.add(line ? 'draw' : 'show')
				setTimeout(() => {
					p.classList.remove('draw', 'show')
					if (line) p.removeAttribute('pathLength')
					old === null ? p.removeAttribute('style') : p.setAttribute('style', old)
				}, i * step + 1100)
			})
		}
		// Zeichnungen dürfen :host gestalten. Die Hülle sorgt dafür, dass sie ihren Platz nicht verlassen.
		const frame = h('div.frame', {}, host)
		frame.play = host.play
		return frame
	},

	image(c, ctx) {
		const img = h('img', { src: ctx.url(`/files/${c.file}`), alt: c.title || tr('Bild'), draggable: false, loading: 'lazy', width: c.w, height: c.h, onload: () => { box.classList.add('loaded'); ctx.resize() } })
		const box = h('div.picture', {}, img, c.source && h('span.source', {}, c.source))
		if (c.w && c.h) box.style.aspectRatio = `${c.w} / ${Math.min(c.h, c.w * 1.6)}`
		if (img.complete) box.classList.add('loaded')
		return box
	},

	mock(c, ctx) {
		const src = () => `${ctx.url(`/cards/${c.id}/frame`)}?r=${c.edited?.ts || c.ts}${isDark() ? '&theme=dark' : ''}`
		const frame = h('iframe', { src: src(), sandbox: 'allow-scripts', loading: 'lazy', title: c.title })
		const el = h('div.mock', { style: { height: `${c.height}px` } }, frame)
		el.theme = () => { frame.src = src() }
		return el
	},

	diagram(c, ctx) {
		const box = h('div.diagram', {}, h('div.waitbox'))
		let live = false, done = false
		box.play = () => {
			live = true
			if (done) draw(box)
		}
		box.theme = () => render()
		const render = () => diagram(c, box, ctx).then(ok => {
			done = ok
			if (ok && live) draw(box)
			live = false
		})
		render()
		return box
	},
}

// ---------------------------------------------------------------- Diagramme
// Mermaid rechnet die Anordnung, das Aussehen kommt von hier.

let ready = null, number = 0, queue = Promise.resolve()
function load() {
	return ready ||= new Promise((ok, no) => document.head.append(h('script', { src: '/vendor/mermaid.min.js', onload: ok, onerror: () => { ready = null; no(new Error(tr('Mermaid lädt nicht'))) } })))
}

function diagram(c, box, ctx) {
	// Mermaid arbeitet mit globalen Einstellungen, deshalb immer eins nach dem anderen.
	return queue = queue.catch(() => {}).then(() => drawDiagram(c, box, ctx))
}

async function drawDiagram(c, box, ctx) {
	try {
		await load()
		await document.fonts.load(`500 15px ${FONT}`).catch(() => {})
	} catch {
		box.replaceChildren(h('p.error', {}, tr('Das Zeichenprogramm lädt nicht. Lade die Seite neu.')))
		return false
	}
	const v = cssColor, { mermaid } = window
	const soft = [1, 2, 3, 4, 5, 6].map(i => v(`--t${i}`))
	mermaid.initialize({
		startOnLoad: false, securityLevel: 'strict', theme: 'base', suppressErrorRendering: true, htmlLabels: false, fontFamily: FONT,
		flowchart: { htmlLabels: false, curve: 'basis', padding: 16, nodeSpacing: 36, rankSpacing: 44, wrappingWidth: 180, useMaxWidth: true },
		themeVariables: {
			useGradient: false, darkMode: isDark(), background: v('--card'), fontSize: '15px', fontFamily: FONT,
			primaryColor: v('--raised'), primaryTextColor: v('--ink'), primaryBorderColor: v('--line-strong'), lineColor: v('--ink-3'), textColor: v('--ink'),
			secondaryColor: soft[0], tertiaryColor: v('--card'), tertiaryBorderColor: v('--line-strong'), clusterBkg: v('--area'), clusterBorder: v('--line'),
			edgeLabelBackground: v('--card'), noteBkgColor: soft[3], noteTextColor: v('--ink'), noteBorderColor: soft[3],
			actorBkg: soft[0], actorBorder: soft[0], actorTextColor: v('--ink'), actorLineColor: v('--line-strong'), signalColor: v('--ink-2'), signalTextColor: v('--ink'),
			activationBkgColor: soft[0], activationBorderColor: v('--c1'), labelBoxBkgColor: soft[3], labelBoxBorderColor: soft[3], labelTextColor: v('--ink'), loopTextColor: v('--ink'),
			pieStrokeColor: v('--card'), pieStrokeWidth: '3px', pieOuterStrokeWidth: '0', pieTitleTextColor: v('--ink'), pieSectionTextColor: '#fff', pieLegendTextColor: v('--ink'), pieOpacity: '1',
			...Object.fromEntries(soft.flatMap((x, i) => [[`cScale${i}`, x], [`cScaleLabel${i}`, v('--ink')], [`cScaleInv${i}`, v('--ink')], [`pie${i + 1}`, v(`--c${i + 1}`)], [`fillType${i}`, x]])),
			gridColor: v('--line'), sectionBkgColor: v('--area'), altSectionBkgColor: v('--card'), taskBkgColor: v('--c1'), taskBorderColor: v('--c1'), taskTextColor: '#fff', taskTextOutsideColor: v('--ink'), doneTaskBkgColor: v('--ink-3'), doneTaskBorderColor: v('--ink-3'), activeTaskBkgColor: v('--c2'), activeTaskBorderColor: v('--c2'),
		},
	})
	const id = `dia-${++number}`
	try {
		let { svg } = await mermaid.render(id, c.mermaid)
		// Sehr breite Abläufe werden auf der Karte winzig: lieber von oben nach unten.
		const sideways = /^(\s*(?:flowchart|graph)\s+)(?:LR|RL)\b/m
		if (sideways.test(c.mermaid) && Number(svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/)?.[1]) > 820) ({ svg } = await mermaid.render(`${id}b`, c.mermaid.replace(sideways, '$1TB')))
		// Im Modus „strict“ säubert Mermaid selbst, die CSP verhindert zusätzlich jedes Skript.
		box.innerHTML = svg
		const el = box.firstElementChild, vb = el.viewBox?.baseVal
		if (vb?.width) {
			Object.assign(el.style, { maxWidth: '100%', width: `${Math.min(576, vb.width)}px`, height: 'auto' })
			el.removeAttribute('height')
		}
		if (el.classList.contains('flowchart')) polish(el)
		ctx.resize()
		return true
	} catch (e) {
		document.getElementById(`d${id}`)?.remove()
		const message = String(e.message || e).slice(0, 600)
		box.replaceChildren(h('p.error', {}, tr('Das Diagramm hat einen Fehler. Der Agent weiß Bescheid.')), h('pre', {}, message))
		ctx.broken(c, message)
		ctx.resize()
		return false
	}
}

// Flussdiagramme: runde Formen, Farbe nach Rolle (Start, Entscheidung, Ergebnis), weiche Linien.
function polish(svg) {
	const names = new Map()
	for (const n of svg.querySelectorAll('.node')) {
		const m = n.id.match(/flowchart-(.+)-\d+$/)
		if (m) names.set(m[1], n)
	}
	const into = new Set(), out = new Set()
	for (const p of svg.querySelectorAll('.flowchart-link')) {
		const key = (p.dataset.id || '').replace(/^L_/, '').replace(/_\d+$/, '')
		for (const a of names.keys()) if (key.startsWith(`${a}_`) && names.has(key.slice(a.length + 1))) {
			out.add(a)
			into.add(key.slice(a.length + 1))
			p.dataset.from = a
		}
		// Punkte, die in Pfeilrichtung laufen. Sichtbar beim Darüberfahren.
		const flow = p.cloneNode()
		flow.removeAttribute('marker-end')
		flow.removeAttribute('marker-start')
		flow.removeAttribute('id')
		flow.removeAttribute('style')
		flow.setAttribute('class', 'flow')
		p.after(flow)
	}
	for (const [name, n] of names) {
		const shape = n.querySelector('.label-container')
		const own = shape?.getAttribute('style')?.includes('fill') || [...n.classList].some(k => !['node', 'default', 'clickable'].includes(k))
		if (!own) n.classList.add(n.querySelector('polygon.label-container') ? 'ask' : !into.has(name) ? 'first' : !out.has(name) ? 'last' : 'mid')
		// Mermaid färbt Schrift mit !important, deshalb direkt am Element.
		if (n.classList.contains('first')) for (const t of n.querySelectorAll('text, tspan')) t.style.setProperty('fill', 'var(--on-ink)', 'important')
		if (shape?.tagName === 'rect') {
			const r = Math.min(14, shape.height.baseVal.value / 2)
			shape.setAttribute('rx', r)
			shape.setAttribute('ry', r)
		}
	}
	for (const r of svg.querySelectorAll('.cluster rect')) if (r.width.baseVal.value > 20) r.setAttribute('rx', 18)
}

// Kästen und Linien erscheinen von oben nach unten.
function draw(box) {
	const svg = box.querySelector('svg')
	if (!svg || !svg.animate) return
	const top = svg.getBoundingClientRect().top, height = svg.getBoundingClientRect().height || 1
	const at = el => Math.max(0, (el.getBoundingClientRect().top - top) / height) * 1500
	for (const n of svg.querySelectorAll('.node, .cluster, .actor, .edgeLabel, .messageText, .mindmap-node')) n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: at(n), fill: 'backwards', easing: 'ease-out' })
	for (const p of svg.querySelectorAll('.flowchart-link, .messageLine0, .messageLine1')) p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: at(p) + 220, fill: 'backwards' })
	svg.classList.add('running')
	setTimeout(() => svg.classList.remove('running'), 5000)
}

// ---------------------------------------------------------------- Zahlen

function tipFor(box) {
	const el = h('div.tip', { hidden: true })
	box.append(el)
	return {
		show(x, y, title, rows) {
			el.replaceChildren(h('small', {}, title), ...rows.map(([color, name, value]) => h('div', {}, h('i', { style: { background: color } }), h('b', {}, value), name && h('span', {}, name))))
			el.hidden = false
			const w = box.offsetWidth
			el.style.transform = `translate(${Math.min(Math.max(x - el.offsetWidth / 2, 0), w - el.offsetWidth)}px, ${Math.max(y - el.offsetHeight - 12, -8)}px)`
		},
		hide: () => { el.hidden = true },
	}
}

function ticks(lo, hi, n = 4) {
	if (lo === hi) hi = lo + 1
	const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw))
	const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(x => x >= raw)
	const out = []
	const first = Math.floor(lo / step) * step
	for (let i = 0, v = first; i < 20 && v < hi + step * 0.999; v = first + ++i * step) out.push(Math.round(v / p * 1000) * p / 1000)
	return out
}

const legend = names => h('ul.legend', {}, names.map((n, i) => h('li', {}, h('i', { style: { background: series(i) } }), n)))
const hiddenTable = (labels, rows) => h('table.sr', {}, h('tbody', {}, h('tr', {}, h('th'), rows.map(r => h('th', {}, r.name))), labels.map((l, i) => h('tr', {}, h('th', {}, l), rows.map(r => h('td', {}, r.values[i] ?? ''))))))

function chart(c) {
	const unit = c.unit ? ` ${c.unit}` : ''
	const labels = c.labels || c.data.map(d => d.label)
	const rows = c.series || [{ name: c.title || tr('Wert'), values: c.data.map(d => d.value) }]
	const type = c.chart || 'bar'
	if (type === 'donut') return donut(c, unit)
	if (type === 'bar') return bars(labels, rows, unit)
	return plot(type, labels, rows, unit, c.wide)
}

const one = rows => rows.length === 1
const tint = (rows, i) => one(rows) ? 'var(--mark)' : series(i)

function bars(labels, rows, unit) {
	const max = Math.max(...rows.flatMap(r => r.values.map(v => Math.abs(v ?? 0))), 1e-9)
	const all = []
	const box = h('div.chart', {}, !one(rows) && legend(rows.map(r => r.name)), h('dl.bars', {}, labels.map((l, i) => h('div', {}, h('dt', {}, l), h('dd', {}, rows.map((r, k) => {
		const v = r.values[i]
		if (v === null) return null
		const bar = h('i', { style: { width: `${Math.max(0.8, Math.abs(v) / max * 100)}%`, background: tint(rows, k) } })
		all.push(bar)
		return h('div', { title: one(rows) ? undefined : r.name }, h('div.track', {}, bar), h('span', {}, fmt(v), unit))
	}))))))
	box.play = () => all.forEach((b, i) => b.animate([{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 900, delay: i * 60, fill: 'backwards', easing: 'cubic-bezier(.2,.9,.25,1)' }))
	return box
}

function plot(type, labels, rows, unit, wide) {
	const W = wide === false ? 268 : 576, H = wide === false ? 190 : 280
	const values = rows.flatMap(r => r.values).filter(v => v !== null)
	const marks = ticks(Math.min(0, ...values), Math.max(0, ...values))
	const lo = marks[0], hi = marks.at(-1)
	const L = Math.max(...marks.map(m => textWidth(fmt(m), 12))) + 12, R = 14, T = 14, B = 28
	const y = v => T + (hi - v) / (hi - lo) * (H - T - B)
	const band = (W - L - R) / labels.length
	const x = i => type === 'column' ? L + band * (i + 0.5) : labels.length === 1 ? (L + W - R) / 2 : L + 6 + i * (W - L - R - 12) / (labels.length - 1)
	const every = Math.ceil(Math.max(...labels.map(l => Math.min(textWidth(l, 12), 110))) / Math.max(1, (W - L - R) / labels.length - 10))
	const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' })
	for (const m of marks) svg.append(s('line', { class: m === 0 ? 'axis' : 'grid', x1: L, x2: W - R, y1: y(m), y2: y(m) }), s('text', { class: 'tick', x: L - 8, y: y(m), 'text-anchor': 'end', 'dominant-baseline': 'central' }, fmt(m)))
	labels.forEach((l, i) => {
		if (i % every) return
		let t = l
		while (textWidth(t, 12) > 116 && t.length > 4) t = `${t.slice(0, -2).trimEnd()}…`
		svg.append(s('text', { class: 'tick', x: x(i), y: H - 8, 'text-anchor': type !== 'column' && i === 0 ? 'start' : type !== 'column' && i === labels.length - 1 ? 'end' : 'middle' }, t))
	})
	const cross = s('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' })
	svg.append(cross)
	const moves = []
	if (type === 'column') {
		const w = Math.min(24, (band * 0.72 - (rows.length - 1) * 2) / rows.length)
		rows.forEach((r, k) => r.values.forEach((v, i) => {
			if (v === null) return
			const px = x(i) - (rows.length * (w + 2) - 2) / 2 + k * (w + 2), y0 = y(0), y1 = y(v), up = v >= 0 ? 1 : -1
			const rad = Math.min(4, w / 2, Math.abs(y1 - y0))
			const p = s('path', { d: `M${px} ${y0}V${y1 + up * rad}Q${px} ${y1} ${px + rad} ${y1}H${px + w - rad}Q${px + w} ${y1} ${px + w} ${y1 + up * rad}V${y0}Z`, style: `fill:${tint(rows, k)};transform-origin:0 ${y0}px` })
			svg.append(p)
			moves.push(() => p.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 800, delay: i * 50 + k * 30, fill: 'backwards', easing: 'cubic-bezier(.2,.9,.25,1)' }))
			if (one(rows) && labels.length <= 12 && band > 34) svg.append(s('text', { class: 'value', x: x(i), y: y1 - up * 8, 'text-anchor': 'middle', 'dominant-baseline': up > 0 ? 'auto' : 'hanging' }, fmt(v)))
		}))
	} else rows.forEach((r, k) => {
		const pts = r.values.map((v, i) => v === null ? null : [x(i), y(v)]).filter(Boolean)
		if (!pts.length) return
		const d = smooth(pts), color = tint(rows, k)
		if (type === 'area' || one(rows)) {
			const fill = s('path', { d: `${d}L${pts.at(-1)[0]} ${y(0)}L${pts[0][0]} ${y(0)}Z`, style: `fill:${color};opacity:.1` })
			svg.append(fill)
			moves.push(() => fill.animate([{ opacity: 0 }, { opacity: 0.1 }], { duration: 700, delay: 700, fill: 'backwards' }))
		}
		const line = s('path', { d, class: 'line', style: `stroke:${color}` }), dot = s('circle', { cx: pts.at(-1)[0], cy: pts.at(-1)[1], r: 5, class: 'dot', style: `fill:${color}` })
		svg.append(line, dot)
		moves.push(() => {
			const n = line.getTotalLength()
			line.animate([{ strokeDasharray: `${n} ${n}`, strokeDashoffset: n }, { strokeDasharray: `${n} ${n}`, strokeDashoffset: 0 }], { duration: 1200, easing: 'cubic-bezier(.5,0,.2,1)' })
			dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 1100, fill: 'backwards' })
		})
	})
	const box = h('div.chart.plot', {}, !one(rows) && legend(rows.map(r => r.name)), hiddenTable(labels, rows))
	const area = h('div.plot-area', { tabindex: 0, 'aria-label': tr('Werte mit den Pfeiltasten ansehen') }, svg)
	box.append(area)
	const tip = tipFor(area)
	let at = -1
	const show = i => {
		at = i
		const k = area.offsetWidth / W
		cross.setAttribute('x1', x(i))
		cross.setAttribute('x2', x(i))
		cross.setAttribute('visibility', type === 'column' ? 'hidden' : 'visible')
		const high = Math.max(...rows.map(r => r.values[i]).filter(v => v !== null), lo)
		tip.show(x(i) * k, y(high) * k, labels[i], rows.map((r, j) => [tint(rows, j), one(rows) ? '' : r.name, r.values[i] === null ? tr('kein Wert') : fmt(r.values[i]) + unit]))
	}
	const hide = () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); at = -1 }
	area.addEventListener('pointermove', e => {
		const b = area.getBoundingClientRect(), px = (e.clientX - b.left) / b.width * W
		show(labels.reduce((best, _, i) => Math.abs(x(i) - px) < Math.abs(x(best) - px) ? i : best, 0))
	})
	area.addEventListener('pointerleave', hide)
	area.addEventListener('blur', hide)
	area.addEventListener('keydown', e => {
		const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
		if (!d) return
		e.preventDefault()
		e.stopPropagation()
		show(Math.min(labels.length - 1, Math.max(0, at + d)))
	})
	box.play = () => moves.forEach(f => f())
	return box
}

// Monotone Kurve: weich, aber ohne über die Werte hinauszuschießen.
function smooth(p) {
	if (p.length < 3) return `M${p.map(a => a.join(' ')).join('L')}`
	const m = p.slice(1).map((b, i) => (b[1] - p[i][1]) / (b[0] - p[i][0]))
	const t = p.map((_, i) => i === 0 ? m[0] : i === p.length - 1 ? m.at(-1) : m[i - 1] * m[i] <= 0 ? 0 : 2 * m[i - 1] * m[i] / (m[i - 1] + m[i]))
	let d = `M${p[0].join(' ')}`
	for (let i = 0; i < p.length - 1; i++) {
		const dx = (p[i + 1][0] - p[i][0]) / 3
		d += `C${p[i][0] + dx} ${p[i][1] + t[i] * dx} ${p[i + 1][0] - dx} ${p[i + 1][1] - t[i + 1] * dx} ${p[i + 1].join(' ')}`
	}
	return d
}

function donut(c, unit) {
	const sum = c.data.reduce((a, d) => a + d.value, 0) || 1
	const R = 88, r = 58, svg = s('svg', { viewBox: '-100 -100 200 200', 'aria-hidden': 'true' })
	const big = h('b', {}, fmt(sum) + unit), small = h('small', {}, 'zusammen')
	const arcs = [], rows = []
	const hover = i => {
		arcs.forEach((a, j) => a.classList.toggle('dim', i !== null && i !== j))
		big.textContent = i === null ? fmt(sum) + unit : `${Math.round(c.data[i].value / sum * 100)} %`
		small.textContent = i === null ? 'zusammen' : c.data[i].label
	}
	let a = -Math.PI / 2
	c.data.forEach((d, i) => {
		const part = d.value / sum * Math.PI * 2, b = a + part, gap = c.data.length > 1 ? Math.min(0.014, part / 4) : 0
		const pt = (rad, w) => `${rad * Math.cos(w)} ${rad * Math.sin(w)}`
		const end = part >= Math.PI * 2 - 1e-6 ? b - 0.0001 : b - gap
		const big = end - a - gap > Math.PI ? 1 : 0
		const p = s('path', { d: `M${pt(R, a + gap)}A${R} ${R} 0 ${big} 1 ${pt(R, end)}L${pt(r, end)}A${r} ${r} 0 ${big} 0 ${pt(r, a + gap)}Z`, style: `fill:${series(i)}`, onpointerenter: () => hover(i), onpointerleave: () => hover(null) })
		arcs.push(p)
		svg.append(p)
		rows.push(h('li', { tabindex: 0, onpointerenter: () => hover(i), onpointerleave: () => hover(null), onfocus: () => hover(i), onblur: () => hover(null) }, h('i', { style: { background: series(i) } }), h('span', {}, d.label), h('b', {}, fmt(d.value), unit)))
		a = b
	})
	const box = h('div.chart.donut', {}, h('div.ring', {}, svg, h('div', {}, big, small)), h('ul', {}, rows))
	box.play = () => arcs.forEach((p, i) => p.animate([{ transform: 'scale(.6) rotate(-40deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 800, delay: i * 70, fill: 'backwards', easing: 'cubic-bezier(.2,.9,.25,1)' }))
	return box
}

// ---------------------------------------------------------------- Einordnen

function matrix(c) {
	const W = 576, H = 400, dots = []
	const taken = c.items.map(i => ({ x: i.x / 100 * (W - 48) + 18, y: (100 - i.y) / 100 * (H - 48) + 18, w: 12, h: 12 }))
	const el = h('div.matrix', {}, h('i.mid-x'), h('i.mid-y'), h('span.axis-y', {}, c.axes.y), h('span.axis-x', {}, c.axes.x))
	c.items.forEach((it, n) => {
		const p = taken[n], w = textWidth(it.label, 14, 500) + 8, cx = p.x + 6, cy = p.y + 6
		const spots = [[cx + 14, cy - 10], [cx - 14 - w, cy - 10], [cx - w / 2, cy - 32], [cx - w / 2, cy + 12], [cx + 10, cy - 28], [cx + 10, cy + 8]]
		const cost = ([x, y]) => taken.reduce((a, t) => a + Math.max(0, Math.min(x + w, t.x + t.w) - Math.max(x, t.x)) * Math.max(0, Math.min(y + 20, t.y + t.h) - Math.max(y, t.y)), 0) + (x < 4 || x + w > W - 4 || y < 4 || y > H - 24 ? 1e5 : 0)
		const [x, y] = spots.reduce((a, b) => cost(b) < cost(a) - 1 ? b : a)
		taken.push({ x, y, w, h: 20 })
		const pos = (a, b) => ({ left: `${a / W * 100}%`, top: `${b / H * 100}%` })
		const g = [h(`i.dot${it.highlight ? '.hot' : ''}`, { style: pos(cx, cy) }), h(`span.name${it.highlight ? '.hot' : ''}`, { style: pos(x, y) }, it.label)]
		dots.push(g)
		el.append(...g)
	})
	el.play = () => dots.forEach((g, i) => g.forEach(x => x.animate([{ opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1 }], { duration: 450, delay: 200 + i * 110, fill: 'backwards', easing: 'cubic-bezier(.3,1.6,.5,1)' })))
	return el
}

function mindmap(c) {
	const size = d => d === 0 ? 18 : d === 1 ? 16 : 14.5, weight = d => d < 2 ? 600 : 450, max = d => d === 0 ? 150 : 170
	const depth = n => 1 + Math.max(0, ...n.children.map(depth))
	const make = (n, d, color) => {
		const lines = wrap(n.text, size(d), weight(d), max(d)), lh = size(d) * 1.3
		const pad = d === 0 ? [18, 12] : d === 1 ? [13, 8] : [8, 3]
		const w = Math.max(...lines.map(l => textWidth(l, size(d), weight(d)))) + pad[0] * 2 + 2, hh = lines.length * lh + pad[1] * 2
		const kids = n.children.map((k, i) => make(k, d + 1, d === 0 ? series(i) : color))
		const gap = d === 0 ? 20 : 8
		return { d, lines, lh, w, h: hh, kids, color, gap, span: Math.max(hh, kids.reduce((a, k) => a + k.span, 0) + gap * Math.max(0, kids.length - 1)) }
	}
	const root = make(c.root, 0)
	// Flache Mindmaps wachsen zu beiden Seiten, tiefe nur nach rechts. So bleibt die Schrift groß.
	const left = []
	let right = root.kids
	if (depth(c.root) <= 3 && root.kids.length > 2) {
		const total = root.kids.reduce((a, k) => a + k.span, 0)
		let sum = 0
		right = []
		for (const k of root.kids) {
			(sum < total / 2 ? right : left).push(k)
			sum += k.span
		}
	}
	const gapX = 44, g = s('g'), lines = s('g'), order = []
	let box = [0, 0, 0, 0]
	const grow = (x, y, n) => { box = [Math.min(box[0], x), Math.min(box[1], y - n.h / 2), Math.max(box[2], x + n.w), Math.max(box[3], y + n.h / 2)] }
	const put = (n, x, y) => {
		const el = s('g', { class: `twig d${Math.min(n.d, 2)}`, style: n.color ? `--twig:${n.color}` : '' },
			n.d < 2 && s('rect', { x, y: y - n.h / 2, width: n.w, height: n.h, rx: n.d === 0 ? Math.min(20, n.h / 2) : 12 }),
			n.lines.map((l, i) => s('text', { x: x + n.w / 2, y: y + (i - (n.lines.length - 1) / 2) * n.lh, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': size(n.d), 'font-weight': weight(n.d) }, l)))
		g.append(el)
		grow(x, y, n)
		return el
	}
	const spread = (kids, from, side, gap) => {
		let y = from.y - (kids.reduce((a, k) => a + k.span, 0) + gap * (kids.length - 1)) / 2
		for (const k of kids) {
			const cy = y + k.span / 2
			y += k.span + gap
			const x = side > 0 ? from.edge + gapX : from.edge - gapX - k.w
			const a = from.edge, b = side > 0 ? x : x + k.w, m = (a + b) / 2
			const p = s('path', { d: `M${a} ${from.y}C${m} ${from.y} ${m} ${cy} ${b} ${cy}`, class: 'branch', style: `stroke:${k.color};stroke-width:${k.d === 1 ? 3 : 2}` })
			lines.append(p)
			order.push([p, put(k, x, cy), k.d])
			spread(k.kids, { edge: side > 0 ? x + k.w : x, y: cy }, side, k.gap)
		}
	}
	const top = put(root, -root.w / 2, 0)
	spread(right, { edge: root.w / 2, y: 0 }, 1, root.gap)
	spread(left, { edge: -root.w / 2, y: 0 }, -1, root.gap)
	const w = box[2] - box[0] + 8, hh = box[3] - box[1] + 8
	const svg = s('svg', { viewBox: `${box[0] - 4} ${box[1] - 4} ${w} ${hh}`, role: 'img', 'aria-label': `Mindmap: ${c.root.text}` }, lines, g)
	Object.assign(svg.style, { width: `${Math.min(w * 1.1, 576)}px`, maxWidth: '100%' })
	const el = h('div.mindmap', {}, svg)
	el.play = () => {
		top.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 })
		order.forEach(([p, n], i) => {
			const delay = 250 + i * Math.min(90, 2200 / order.length), len = p.getTotalLength()
			p.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: 420, delay, fill: 'backwards', easing: 'ease-out' })
			n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: delay + 260, fill: 'backwards' })
		})
	}
	return el
}
