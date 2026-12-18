// Tabellen auf dem Brett: auf der Karte eine Vorschau, groß ein Blatt zum Bearbeiten wie in Excel.
import { h, icon, iconButton, toast } from './util.js'
import { compute, totals, show, letter, address, isErr, readInput, readDelimited, guessColumn, shiftFormula, moveFormula, editText, toCsv, TYPES, MAX } from './sheet.js'
import { t as tr, plural, LOCALE } from './i18n.js'

const PREVIEW = 12
const TYPE_LABEL = { text: tr('Text'), number: tr('Zahl'), money: tr('Geld'), percent: tr('Prozent'), date: tr('Datum'), check: tr('Haken'), choice: tr('Auswahl') }
const CURRENCIES = ['EUR', 'CHF', 'USD', 'GBP']
const isNum = col => ['number', 'money', 'percent'].includes(col.type)
const clone = x => structuredClone(x)
const blank = v => v === null || v === undefined || v === ''
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

function compare(a, b) {
	if (blank(a) || isErr(a)) return blank(b) || isErr(b) ? 0 : 1
	if (blank(b) || isErr(b)) return -1
	if (typeof a === 'number' && typeof b === 'number') return a - b
	return String(a).localeCompare(String(b), LOCALE, { numeric: true, sensitivity: 'base' })
}

// Reihenfolge der Zeilen, wie sie gezeigt werden. Sortieren und Suchen ändern nichts an den Daten.
function orderOf(t, values, sort, query) {
	let order = values.map((_, i) => i)
	if (query) {
		const q = query.toLowerCase()
		order = order.filter(i => values[i].some((v, c) => show(v, t.columns[c]).toLowerCase().includes(q)))
	}
	if (sort) {
		const blanksLast = (a, b) => (blank(values[a][sort.c]) - blank(values[b][sort.c]))
		order.sort((a, b) => blanksLast(a, b) || sort.dir * compare(values[a][sort.c], values[b][sort.c]) || a - b)
	}
	return order
}

// Inhalt einer Zelle: Zahl rechtsbündig, Fehler rot, Häkchen als Kästchen, Auswahl als Etikett.
function fill(td, v, col, top, raw) {
	td.className = ''
	td.style.removeProperty('--bar')
	td.title = typeof raw === 'string' && raw[0] === '=' ? raw : ''
	if (isErr(v)) {
		td.classList.add('err')
		td.textContent = show(v)
		return
	}
	if (col.type === 'check' && (typeof v === 'boolean' || blank(v))) {
		td.classList.add('check')
		td.replaceChildren(h(`span.box${v ? '.on' : ''}`, { role: 'img', 'aria-label': v ? 'erledigt' : 'offen' }, v && icon('check')))
		return
	}
	if (col.type === 'choice' && typeof v === 'string' && v) {
		const i = (col.options || []).indexOf(v)
		td.replaceChildren(h(`span.tag.t${i < 0 ? 0 : (i % 6) + 1}`, {}, v))
		return
	}
	td.textContent = show(v, col)
	if (typeof v === 'number') {
		td.classList.add('num')
		if (v < 0) td.classList.add('neg')
		if (col.bar && top) td.style.setProperty('--bar', `${clamp(Math.abs(v) / top * 100, 0, 100).toFixed(1)}%`)
	}
	if (typeof raw === 'string' && raw[0] === '=') td.classList.add('formula')
}

const tops = (t, values) => t.columns.map((col, c) => col.bar ? Math.max(0, ...values.map(r => typeof r[c] === 'number' ? Math.abs(r[c]) : 0)) : 0)

function head(t, sort, cell) {
	return h('thead', {}, h('tr', {}, h('th.corner', { 'aria-hidden': 'true' }), t.columns.map((col, c) => cell(col, c, sort?.c === c ? sort.dir : 0))))
}
function foot(t, values) {
	const sums = totals(t, values)
	return h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Σ'), sums.map((v, c) => {
		const td = h('td')
		if (v !== null) {
			td.textContent = typeof v === 'string' ? v : show(v, t.columns[c])
			if (typeof v === 'number') td.className = `num${v < 0 ? ' neg' : ''}`
			if (isErr(v)) td.className = 'err'
		}
		return td
	})))
}
const sortMark = dir => dir ? h('span.sort', { 'aria-label': dir > 0 ? 'aufsteigend' : 'absteigend' }, icon(dir > 0 ? 'arrow-up' : 'arrow-down')) : null

// ---------------------------------------------------------------- Karte

export function tableCard(c, ctx) {
	let sort = null
	const box = h('div.sheet')
	const draw = () => {
		const values = compute(c), order = orderOf(c, values, sort), top = tops(c, values)
		const body = h('tbody', {}, order.slice(0, PREVIEW).map(r => h('tr', {}, h('th', { scope: 'row' }, r + 1), c.columns.map((col, k) => {
			const td = h('td')
			fill(td, values[r][k], col, top[k], c.rows[r][k])
			const raw = c.rows[r][k]
			if (col.type === 'check' && ctx.own(c) && (typeof raw === 'boolean' || blank(raw))) {
				const mark = td.firstChild
				td.replaceChildren(h('button.tick-cell', { type: 'button', title: raw ? tr('Haken wegnehmen') : tr('Abhaken'), onclick: () => ctx.patch(c.id, { cells: { [address(r, k)]: !raw } }) }, mark))
			}
			return td
		}))))
		const table = h('table.grid', {}, head(c, sort, (col, k, dir) => h(`th${isNum(col) ? '.num' : ''}`, { scope: 'col' },
			h('button.col', { type: 'button', title: tr('Sortieren'), onclick: () => { sort = sort?.c !== k ? { c: k, dir: 1 } : sort.dir > 0 ? { c: k, dir: -1 } : null; draw() } },
				h('small', {}, letter(k)), h('span', {}, col.name), sortMark(dir)))), body, c.total && foot(c, values))
		const more = order.length - PREVIEW
		box.replaceChildren(h('div.sheet-scroll', {}, table),
			h('div.sheet-foot', {}, h('span', {}, plural(values.length, '1 Zeile', '{n} Zeilen') + (sort ? tr(', sortiert') : '')),
				h('button.btn.small', { type: 'button', onclick: () => ctx.enlarge(c) }, icon('sheet'), more > 0 ? tr('Alle {n} zeigen', { n: order.length }) : ctx.own(c) ? tr('Bearbeiten') : tr('Groß zeigen'))))
		ctx.resize()
	}
	draw()
	return box
}

// ---------------------------------------------------------------- Blatt zum Bearbeiten

export function tableEditor(card, ctx) {
	let t = clone({ columns: card.columns, rows: card.rows, total: !!card.total })
	let values = [], order = [], sort = null, query = ''
	let cur = { r: 0, c: 0 }, anchor = { r: 0, c: 0 } // in gezeigten Zeilen, nicht in Datenzeilen
	let editing = null, cells = [], marked = [], menu = null
	let pending = 0, waiting = null
	const history = []
	const own = ctx.own(card)
	// Hört auf, wenn das Fenster zugeht.
	const off = new AbortController()

	const refEl = h('output.sheet-ref', {})
	const formula = h('input.sheet-formula', { 'aria-label': tr('Inhalt der Zelle'), spellcheck: 'false', autocomplete: 'off', readonly: !own,
		onkeydown: e => {
			if (e.key === 'Enter') { e.preventDefault(); commitText(formula.value, cur); focusGrid() }
			if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); paint(); focusGrid() }
		},
		onchange: () => commitText(formula.value, cur) })
	const find = h('input.sheet-find', { type: 'search', placeholder: tr('Suchen'), 'aria-label': tr('Zeilen suchen'), oninput: () => { query = find.value.trim(); draw() } })
	const undoBtn = iconButton('undo-2', tr('Rückgängig (Strg+Z)'), undo)
	const sumBtn = h('button.btn.small', { type: 'button', title: tr('Summenzeile zeigen oder verstecken'), onclick: () => setAll({ ...t, total: !t.total }) }, icon('sigma'), tr('Summe'))
	const bar = h('div.sheet-bar', {}, refEl, formula, h('label.sheet-search', {}, icon('search'), find),
		own && h('div.sheet-actions', {},
			h('button.btn.small', { type: 'button', onclick: () => insertRow(t.rows.length) }, icon('plus'), tr('Zeile')),
			h('button.btn.small', { type: 'button', onclick: () => insertCol(t.columns.length) }, icon('plus'), tr('Spalte')),
			sumBtn, undoBtn),
		h('div.sheet-actions', {},
			ctx.canWrite && h('button.btn.small', { type: 'button', title: tr('Diagramm aus den markierten Zahlenspalten anlegen (ohne Markierung: alle Zahlenspalten)'), onclick: makeChart }, icon('chart-column'), tr('Diagramm')),
			h('button.btn.small', { type: 'button', title: tr('Als CSV-Datei laden, öffnet sich in Excel'), onclick: download }, icon('download'), 'CSV')))
	const grid = h('table.grid.big')
	// Die Tastatur landet in einem unsichtbaren Feld. Nur so kommen Kopieren und Einfügen in allen Browsern an.
	const keysEl = h('textarea.sheet-keys', { 'aria-label': tr('Tabelle: Pfeiltasten wählen, Tippen schreibt, Strg+C und Strg+V kopieren und fügen ein'), autocomplete: 'off', spellcheck: 'false', onkeydown: keys, oncopy: e => copy(e, false), oncut: e => own && copy(e, true), onpaste: paste })
	const focusGrid = () => {
		keysEl.value = ' '
		keysEl.focus({ preventScroll: true })
		keysEl.select()
	}
	const scroll = h('div.sheet-scroll.sheet-sheet', { tabindex: -1, onfocus: focusGrid }, keysEl)
	scroll.append(grid)
	const status = h('p.sheet-status', {})
	const el = h('div.sheet-editor', {}, bar, scroll, status)

	// ------------------------------------------------ Zeichnen

	const dataRow = r => order[r]
	const rawAt = (r, c) => t.rows[dataRow(r)]?.[c] ?? null

	function draw() {
		values = compute(t)
		order = orderOf(t, values, sort, query)
		// Unten steht immer eine leere Zeile: Wer hineinschreibt, legt sie an.
		if (own && t.rows.length < MAX.rows && !query) order.push(t.rows.length)
		const top = tops(t, values), empty = t.columns.map(() => null)
		cells = order.map(() => [])
		const body = h('tbody', {}, order.map((r, i) => h(`tr${r === t.rows.length ? '.ghost' : ''}`, {}, h('th', { scope: 'row', 'data-row': i }, r + 1), t.columns.map((col, c) => {
			const td = h('td')
			fill(td, (values[r] || empty)[c], col, top[c], t.rows[r]?.[c] ?? null)
			td.dataset.r = i
			td.dataset.c = c
			cells[i][c] = td
			return td
		}))))
		grid.replaceChildren(head(t, sort, (col, c, dir) => h(`th${isNum(col) ? '.num' : ''}`, { scope: 'col', 'data-col': c },
			h('span.col', {}, h('small', {}, letter(c)), h('span', {}, col.name), sortMark(dir)),
			iconButton('ellipsis', tr('Spalte {col}: Art, Sortieren, Einfügen, Löschen', { col: letter(c) }), e => { e.stopPropagation(); colMenu(c, e.currentTarget) }, '.col-menu'))),
		body, t.total && foot(t, values))
		sumBtn.classList.toggle('on', t.total)
		undoBtn.disabled = !history.length
		const width = t.columns.length
		cur = { r: clamp(cur.r, 0, Math.max(0, order.length - 1)), c: clamp(cur.c, 0, width - 1) }
		anchor = { r: clamp(anchor.r, 0, Math.max(0, order.length - 1)), c: clamp(anchor.c, 0, width - 1) }
		const shown = order.filter(r => r < t.rows.length).length
		status.textContent = [shown === values.length ? plural(values.length, '1 Zeile', '{n} Zeilen') : tr('{shown} von {n} Zeilen', { shown, n: values.length }), plural(width, '1 Spalte', '{n} Spalten'), sort && tr('sortiert nach {name}', { name: t.columns[sort.c]?.name }), own && tr('Doppelklick oder Enter bearbeitet, = beginnt eine Formel, Einfügen aus Excel geht mit Strg+V')].filter(Boolean).join(' · ')
		paint()
	}

	const range = () => ({ r1: Math.min(cur.r, anchor.r), r2: Math.max(cur.r, anchor.r), c1: Math.min(cur.c, anchor.c), c2: Math.max(cur.c, anchor.c) })
	function paint() {
		for (const td of marked) td.classList.remove('sel', 'cur')
		marked = []
		const g = range()
		if (g.r2 - g.r1 < 400) for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) {
			const td = cells[r]?.[c]
			if (td) { td.classList.add('sel'); marked.push(td) }
		}
		const td = cells[cur.r]?.[cur.c]
		if (td) { td.classList.add('cur'); marked.push(td) }
		const col = t.columns[cur.c]
		refEl.textContent = order.length ? (g.r1 === g.r2 && g.c1 === g.c2 ? address(dataRow(cur.r), cur.c) : `${address(dataRow(g.r1), g.c1)}:${address(dataRow(g.r2), g.c2)}`) : ''
		if (document.activeElement !== formula) formula.value = order.length && col ? editText(rawAt(cur.r, cur.c), col) : ''
	}
	function go(r, c, extend = false) {
		cur = { r: clamp(r, 0, Math.max(0, order.length - 1)), c: clamp(c, 0, t.columns.length - 1) }
		if (!extend) anchor = { ...cur }
		paint()
		cells[cur.r]?.[cur.c]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}

	// ------------------------------------------------ Ändern

	// Jede Änderung ist sofort zu sehen und geht dann an den Server. Was der Server zurückschickt, wartet, bis alles angekommen ist.
	function send(data) {
		pending++
		ctx.patch(card.id, data).finally(() => {
			if (--pending === 0 && waiting) adopt(waiting)
		})
	}
	function setCells(map, remember = true) {
		const old = {}
		for (const [key, v] of Object.entries(map)) {
			const [r, c] = key.split(',').map(Number)
			while (t.rows.length <= r) t.rows.push(t.columns.map(() => null))
			old[key] = t.rows[r][c] ?? null
			t.rows[r][c] = v
		}
		const changed = Object.keys(map).filter(k => JSON.stringify(old[k]) !== JSON.stringify(map[k]))
		if (!changed.length) return draw()
		if (remember) history.push({ cells: Object.fromEntries(changed.map(k => [k, old[k]])) })
		send({ cells: Object.fromEntries(changed.map(k => {
			const [r, c] = k.split(',').map(Number)
			return [address(r, c), map[k]]
		})) })
		draw()
	}
	function setAll(next, remember = true) {
		if (remember) history.push({ all: clone(t) })
		t = clone(next)
		send({ columns: t.columns, rows: t.rows, total: t.total })
		draw()
	}
	function undo() {
		const last = history.pop()
		if (!last) return
		if (last.all) setAll(last.all, false)
		else setCells(last.cells, false)
	}
	function commitText(text, at) {
		if (!own || !order.length) return
		const col = t.columns[at.c]
		const r = dataRow(at.r), before = t.rows[r]?.[at.c] ?? null
		let v = readInput(text, col)
		if (col.type === 'choice' && typeof v === 'string' && v[0] !== '=' && !col.options.includes(v)) {
			if (col.options.length < 20) return setAll({ ...t, columns: t.columns.map((x, i) => i === at.c ? { ...x, options: [...x.options, v] } : x), rows: t.rows.map((row, i) => i === r ? row.map((y, j) => j === at.c ? v : y) : row) })
			v = v.slice(0, 40)
		}
		if (JSON.stringify(v) !== JSON.stringify(before)) setCells({ [`${r},${at.c}`]: v })
	}
	function clearRange() {
		const g = range(), map = {}
		for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) if (dataRow(r) < t.rows.length) map[`${dataRow(r)},${c}`] = t.columns[c].type === 'check' ? false : null
		setCells(map)
	}
	function toggle(r, c) {
		const raw = rawAt(r, c)
		if (typeof raw === 'string' && raw[0] === '=') return
		setCells({ [`${dataRow(r)},${c}`]: !raw })
	}

	const shiftAll = (rows, axis, at, delta) => rows.map(r => r.map(v => shiftFormula(v, axis, at, delta)))
	function insertRow(at) {
		if (t.rows.length >= MAX.rows) return toast(tr('Höchstens {n} Zeilen', { n: MAX.rows }))
		const rows = shiftAll(t.rows, 'row', at, 1)
		rows.splice(at, 0, t.columns.map(c => c.type === 'check' ? false : null))
		setAll({ ...t, rows })
		const shown = order.indexOf(at)
		go(shown < 0 ? order.length - 1 : shown, cur.c)
	}
	function deleteRows(list) {
		let rows = t.rows
		for (const at of [...list].sort((a, b) => b - a)) {
			rows = shiftAll(rows, 'row', at, -1)
			rows.splice(at, 1)
		}
		setAll({ ...t, rows })
	}
	function insertCol(at) {
		if (t.columns.length >= MAX.cols) return toast(tr('Höchstens {n} Spalten', { n: MAX.cols }))
		const columns = [...t.columns]
		columns.splice(at, 0, { name: `Spalte ${letter(t.columns.length)}`, type: 'text' })
		const rows = shiftAll(t.rows, 'col', at, 1).map(r => { const x = [...r]; x.splice(at, 0, null); return x })
		if (sort && sort.c >= at) sort.c++
		setAll({ ...t, columns, rows })
		go(cur.r, at)
	}
	function deleteCol(at) {
		if (t.columns.length === 1) return toast(tr('Eine Spalte muss bleiben'))
		const columns = t.columns.filter((_, i) => i !== at)
		const rows = shiftAll(t.rows, 'col', at, -1).map(r => r.filter((_, i) => i !== at))
		if (sort?.c === at) sort = null
		else if (sort?.c > at) sort.c--
		setAll({ ...t, columns, rows })
	}
	// Neue Art: Was schon drinsteht, wird so gelesen, als wäre es neu eingetippt.
	function setColumn(at, change) {
		const before = t.columns[at], col = { name: before.name, type: before.type, ...change }
		if (col.type !== 'money') delete col.currency
		else col.currency ||= 'EUR'
		if (!isNum(col)) { delete col.bar; delete col.digits }
		if (col.type === 'choice') col.options ||= guessColumn(col.name, t.rows.map(r => r[at]).filter(v => typeof v === 'string')).options || [...new Set(t.rows.map(r => r[at]).filter(v => typeof v === 'string' && v && v[0] !== '='))].slice(0, 20)
		else delete col.options
		for (const k of ['bar', 'digits']) if (col[k] === undefined || col[k] === false) delete col[k]
		const rows = col.type === before.type ? t.rows : t.rows.map(r => r.map((v, i) => i !== at || (typeof v === 'string' && v[0] === '=') ? v : readInput(editText(v, before), col)))
		setAll({ ...t, columns: t.columns.map((x, i) => i === at ? col : x), rows })
	}

	// ------------------------------------------------ Eingabe in der Zelle

	function startEdit(initial) {
		if (!own || !order.length) return
		const col = t.columns[cur.c]
		if (col.type === 'check' && initial === undefined && !(typeof rawAt(cur.r, cur.c) === 'string')) return toggle(cur.r, cur.c)
		const td = cells[cur.r][cur.c], at = { ...cur }
		const list = col.type === 'choice' ? h('datalist', { id: `opts-${card.id}-${at.c}` }, col.options.map(o => h('option', { value: o }))) : null
		const input = h('input.cell-edit', { value: initial ?? editText(rawAt(at.r, at.c), col), spellcheck: 'false', autocomplete: 'off', list: list && list.id, 'aria-label': `Zelle ${address(dataRow(at.r), at.c)}` })
		editing = { input, at, quick: initial !== undefined, td }
		td.classList.add('editing')
		td.replaceChildren(input, list || '')
		input.addEventListener('input', () => { formula.value = input.value; if (editing) editing.lastRef = null })
		input.addEventListener('keydown', e => {
			const move = (dr, dc) => { e.preventDefault(); stopEdit(true); go(at.r + dr, at.c + dc) }
			if (e.key === 'Enter') move(e.shiftKey ? -1 : 1, 0)
			else if (e.key === 'Tab') move(0, e.shiftKey ? -1 : 1)
			else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopEdit(false) }
			else if (editing?.quick && !input.value.startsWith('=') && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) move(...{ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key])
			e.stopPropagation()
		})
		input.addEventListener('blur', () => setTimeout(() => { if (editing?.input === input && !pickingRef) stopEdit(true) }, 0))
		input.focus()
		input.setSelectionRange(input.value.length, input.value.length)
		formula.value = input.value
	}
	function stopEdit(save) {
		if (!editing) return
		const { input, at, td } = editing
		editing = null
		td.classList.remove('editing')
		if (save) commitText(input.value, at)
		else {
			fill(td, values[dataRow(at.r)]?.[at.c] ?? null, t.columns[at.c], tops(t, values)[at.c], rawAt(at.r, at.c))
			paint()
		}
		focusGrid()
	}

	// Beim Tippen einer Formel fügt ein Klick auf eine andere Zelle ihren Namen ein, Ziehen einen Bereich.
	let pickingRef = null, dragSel = false
	grid.addEventListener('pointerdown', e => {
		const td = e.target.closest('td[data-r]'), rowHead = e.target.closest('th[data-row]'), colHead = e.target.closest('th[data-col]')
		if (e.target.closest('.col-menu, .cell-edit')) return
		if (editing && td && editing.input.value.startsWith('=') && td !== editing.td) {
			e.preventDefault()
			pickingRef = { from: { r: +td.dataset.r, c: +td.dataset.c } }
			return
		}
		if (editing) stopEdit(true)
		if (td) {
			const r = +td.dataset.r, c = +td.dataset.c
			if (own && t.columns[c].type === 'check' && e.target.closest('.box') && !e.shiftKey) { toggle(r, c); go(r, c); return }
			go(r, c, e.shiftKey)
			dragSel = true
		} else if (rowHead) {
			const r = +rowHead.dataset.row
			cur = { r, c: t.columns.length - 1 }
			anchor = e.shiftKey ? anchor : { r, c: 0 }
			paint()
			if (own && dataRow(r) < t.rows.length) rowMenu(r, rowHead)
		} else if (colHead) {
			const c = +colHead.dataset.col
			cur = { r: order.length - 1, c }
			anchor = e.shiftKey ? { ...anchor, r: 0 } : { r: 0, c }
			paint()
		}
		focusGrid()
	})
	grid.addEventListener('pointerover', e => {
		const td = e.target.closest('td[data-r]')
		if (!td || !(e.buttons & 1)) return
		if (pickingRef) pickingRef.to = { r: +td.dataset.r, c: +td.dataset.c }
		else if (dragSel) go(+td.dataset.r, +td.dataset.c, true)
	})
	addEventListener('pointerup', () => {
		dragSel = false
		if (!pickingRef || !editing) return
		const { from, to = from } = pickingRef
		pickingRef = null
		const a = address(dataRow(from.r), from.c), b = address(dataRow(to.r), to.c)
		const ref = a === b ? a : `${address(dataRow(Math.min(from.r, to.r)), Math.min(from.c, to.c))}:${address(dataRow(Math.max(from.r, to.r)), Math.max(from.c, to.c))}`
		const { input, lastRef } = editing
		// Wer gleich noch einmal klickt, ersetzt den eben eingefügten Bezug, statt einen zweiten anzuhängen.
		const again = lastRef && input.selectionStart === lastRef.at + lastRef.len
		const at = again ? lastRef.at : input.selectionStart ?? input.value.length
		input.value = input.value.slice(0, at) + ref + input.value.slice(again ? lastRef.at + lastRef.len : input.selectionEnd ?? at)
		input.focus()
		input.setSelectionRange(at + ref.length, at + ref.length)
		editing.quick = false
		editing.lastRef = { at, len: ref.length }
		formula.value = input.value
	}, { signal: off.signal })
	grid.addEventListener('dblclick', e => {
		const td = e.target.closest('td[data-r]')
		if (!td || editing || e.target.closest('.box')) return
		go(+td.dataset.r, +td.dataset.c)
		startEdit(editText(rawAt(cur.r, cur.c), t.columns[cur.c]))
		editing && (editing.quick = false)
	})

	function keys(e) {
		if (editing || e.target !== keysEl) return
		const mod = e.ctrlKey || e.metaKey
		const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
		if (arrows[e.key]) {
			e.preventDefault()
			const [dr, dc] = arrows[e.key]
			if (mod) go(dr ? (dr < 0 ? 0 : order.length - 1) : cur.r, dc ? (dc < 0 ? 0 : t.columns.length - 1) : cur.c, e.shiftKey)
			else go(cur.r + dr, cur.c + dc, e.shiftKey)
		} else if (e.key === 'Tab') { e.preventDefault(); go(cur.r, cur.c + (e.shiftKey ? -1 : 1)) }
		else if (e.key === 'Home') { e.preventDefault(); go(mod ? 0 : cur.r, 0, e.shiftKey) }
		else if (e.key === 'End') { e.preventDefault(); go(mod ? order.length - 1 : cur.r, t.columns.length - 1, e.shiftKey) }
		else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); go(cur.r + (e.key === 'PageDown' ? 20 : -20), cur.c, e.shiftKey) }
		else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); undo() }
		else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); anchor = { r: 0, c: 0 }; cur = { r: order.length - 1, c: t.columns.length - 1 }; paint() }
		else if (!own || mod || e.altKey) return
		else if (e.key === 'Enter' || e.key === 'F2') {
			e.preventDefault()
			if (!order.length) return insertRow(0)
			startEdit(editText(rawAt(cur.r, cur.c), t.columns[cur.c]))
			if (editing) editing.quick = false
		} else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); clearRange() }
		else if (e.key === ' ' && t.columns[cur.c]?.type === 'check') { e.preventDefault(); toggle(cur.r, cur.c) }
		else if (e.key.length === 1 && order.length) { e.preventDefault(); startEdit(e.key) }
	}

	// ------------------------------------------------ Kopieren und Einfügen

	function copy(e, cut) {
		if (editing || !order.length) return
		e.preventDefault()
		const g = range(), raw = [], text = []
		for (let r = g.r1; r <= g.r2; r++) {
			if (dataRow(r) >= t.rows.length) continue
			raw.push(t.rows[dataRow(r)].slice(g.c1, g.c2 + 1))
			text.push(values[dataRow(r)].slice(g.c1, g.c2 + 1).map((v, i) => show(v, t.columns[g.c1 + i], true).replace(/[\t\n\r]+/g, ' ')).join('\t'))
		}
		e.clipboardData.setData('text/plain', text.join('\n'))
		e.clipboardData.setData('web application/x-bierdeckel', JSON.stringify({ raw, from: { r: dataRow(g.r1), c: g.c1 } }))
		// Ältere Browser kennen nur einfache Typen: dann steckt die Herkunft im HTML.
		e.clipboardData.setData('text/html', `<table data-bierdeckel="${encodeURIComponent(JSON.stringify({ raw, from: { r: dataRow(g.r1), c: g.c1 } }))}">${text.map(l => `<tr>${l.split('\t').map(x => `<td>${x.replace(/[<&]/g, ch => ch === '<' ? '&lt;' : '&amp;')}</td>`).join('')}</tr>`).join('')}</table>`)
		if (cut) clearRange()
		toast(cut ? tr('Ausgeschnitten') : plural((g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1), '1 Zelle kopiert', '{n} Zellen kopiert'))
	}
	function paste(e) {
		if (editing || !own) return
		e.preventDefault()
		let inner = null
		try {
			inner = JSON.parse(e.clipboardData.getData('web application/x-bierdeckel') || 'null') || JSON.parse(decodeURIComponent(/data-bierdeckel="([^"]+)"/.exec(e.clipboardData.getData('text/html'))?.[1] || 'null'))
		} catch { inner = null }
		const text = e.clipboardData.getData('text/plain')
		const block = inner?.raw || readDelimited(text)
		if (!block.length) return
		if (sort || query) return toast(tr('Beim Sortieren oder Suchen geht Einfügen nicht. Erst wieder alles zeigen.'))
		const top = order.length ? dataRow(Math.min(cur.r, anchor.r)) : 0, left = Math.min(cur.c, anchor.c)
		const width = Math.max(...block.map(r => r.length))
		if (top + block.length > MAX.rows) return toast(tr('Höchstens {n} Zeilen', { n: MAX.rows }))
		const extra = Math.max(0, left + width - t.columns.length)
		if (t.columns.length + extra > MAX.cols) return toast(tr('Höchstens {n} Spalten', { n: MAX.cols }))
		const value = (x, r, c) => inner ? moveFormula(x, top + r - inner.from.r, left + c - inner.from.c) : readInput(x, t.columns[left + c] || guessColumn('', block.map(row => row[c])))
		if (extra || top + block.length > t.rows.length) {
			const columns = [...t.columns, ...Array.from({ length: extra }, (_, i) => ({ ...guessColumn(`Spalte ${letter(t.columns.length + i)}`, block.map(r => r[width - extra + i])), name: `Spalte ${letter(t.columns.length + i)}` }))]
			const rows = t.rows.map(r => [...r, ...Array(extra).fill(null)])
			while (rows.length < top + block.length) rows.push(columns.map(() => null))
			const next = { ...t, columns }
			block.forEach((line, r) => line.forEach((x, c) => { rows[top + r][left + c] = inner ? value(x, r, c) : readInput(x, columns[left + c]) }))
			setAll({ ...next, rows })
		} else {
			const map = {}
			block.forEach((line, r) => line.forEach((x, c) => { map[`${top + r},${left + c}`] = value(x, r, c) }))
			setCells(map)
		}
		const end = { r: order.indexOf(top + block.length - 1), c: left + width - 1 }
		anchor = { r: order.indexOf(top), c: left }
		go(end.r, end.c, true)
		toast(plural(block.length * width, '1 Zelle eingefügt', '{n} Zellen eingefügt'))
	}

	// ------------------------------------------------ Menüs

	function popup(target, ...content) {
		closeMenu()
		const box = target.getBoundingClientRect(), host = el.getBoundingClientRect()
		menu = h('div.sheet-menu', { role: 'menu', onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); focusGrid() } } }, ...content)
		el.append(menu)
		menu.style.left = `${clamp(box.left - host.left, 0, Math.max(0, host.width - menu.offsetWidth))}px`
		menu.style.top = `${box.bottom - host.top + 4}px`
		menu.querySelector('input, select, button')?.focus()
	}
	function closeMenu() {
		menu?.remove()
		menu = null
	}
	addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target) && !e.target.closest('.col-menu')) closeMenu() }, { capture: true, signal: off.signal })
	const item = (name, label, run) => h('button.menu-item', { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); run(); focusGrid() } }, icon(name), label)

	function colMenu(c, target) {
		const col = t.columns[c]
		const sorting = [
			item('arrow-up', tr('Aufsteigend sortieren'), () => { sort = { c, dir: 1 }; draw() }),
			item('arrow-down', tr('Absteigend sortieren'), () => { sort = { c, dir: -1 }; draw() }),
			sort && item('x', tr('Nicht mehr sortieren'), () => { sort = null; draw() }),
		]
		if (!own) return popup(target, ...sorting)
		const name = h('input', { value: col.name, maxlength: 60, 'aria-label': tr('Name der Spalte'), onchange: () => name.value.trim() && setColumn(c, { name: name.value.trim() }), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); name.blur(); closeMenu(); focusGrid() } } })
		const type = h('select', { 'aria-label': tr('Art der Spalte'), onchange: () => { setColumn(c, { type: type.value }); colMenu(c, grid.querySelector(`th[data-col="${c}"] .col-menu`)) } }, TYPES.map(x => h('option', { value: x, selected: x === col.type }, TYPE_LABEL[x])))
		const extra = []
		if (col.type === 'money') extra.push(h('label.menu-row', {}, tr('Währung'), h('select', { onchange: e => setColumn(c, { ...col, currency: e.target.value }) }, [...new Set([col.currency, ...CURRENCIES])].map(x => h('option', { value: x, selected: x === col.currency }, x)))))
		if (isNum(col)) {
			extra.push(h('label.menu-row', {}, tr('Nachkommastellen'), h('select', { onchange: e => setColumn(c, { ...col, digits: e.target.value === '' ? undefined : Number(e.target.value) }) }, h('option', { value: '' }, tr('automatisch')), [0, 1, 2, 3, 4].map(d => h('option', { value: d, selected: col.digits === d }, d)))))
			extra.push(h('label.menu-row.check-row', {}, h('input', { type: 'checkbox', checked: !!col.bar, onchange: e => setColumn(c, { ...col, bar: e.target.checked }) }), tr('Balken in den Zellen')))
		}
		if (col.type === 'choice') extra.push(h('label.menu-col', {}, tr('Möglichkeiten, mit Komma getrennt'), h('input', { value: col.options.join(', '), onchange: e => setColumn(c, { ...col, options: [...new Set(e.target.value.split(',').map(x => x.trim()).filter(Boolean))].slice(0, 20) }) })))
		popup(target, h('label.menu-col', {}, tr('Spalte {col}', { col: letter(c) }), name), h('label.menu-row', {}, tr('Art'), type), ...extra, h('hr'), ...sorting, h('hr'),
			item('plus', tr('Spalte links einfügen'), () => insertCol(c)),
			item('plus', tr('Spalte rechts einfügen'), () => insertCol(c + 1)),
			item('trash-2', tr('Spalte löschen'), () => deleteCol(c)))
	}
	function rowMenu(r, target) {
		const g = range(), many = (g.r2 > g.r1 ? order.slice(g.r1, g.r2 + 1) : [dataRow(r)]).filter(x => x < t.rows.length)
		popup(target,
			item('plus', tr('Zeile darüber einfügen'), () => insertRow(dataRow(r))),
			item('plus', tr('Zeile darunter einfügen'), () => insertRow(dataRow(r) + 1)),
			item('trash-2', many.length > 1 ? tr('{n} Zeilen löschen', { n: many.length }) : tr('Zeile löschen'), () => deleteRows(many)))
	}

	// ------------------------------------------------ Weitergeben

	function download() {
		const shown = order.filter(r => r < t.rows.length).map(r => values[r])
		const blob = new Blob(['﻿', toCsv(t, shown)], { type: 'text/csv;charset=utf-8' })
		const a = h('a', { href: URL.createObjectURL(blob), download: `${(card.title || tr('Tabelle')).replace(/[\\/:*?"<>|]+/g, ' ')}.csv` })
		a.click()
		setTimeout(() => URL.revokeObjectURL(a.href), 1000)
	}
	// Beschriftung aus der ersten Textspalte, Reihen aus den Zahlenspalten (oder den markierten).
	function makeChart() {
		const g = range()
		const label = t.columns.findIndex(c => !isNum(c))
		const all = t.columns.map((c, i) => i).filter(i => isNum(t.columns[i]))
		const marked = all.filter(i => i >= g.c1 && i <= g.c2)
		const nums = (marked.length ? marked : all).slice(0, 6)
		if (!nums.length) return toast(tr('Für ein Diagramm braucht die Tabelle eine Spalte mit Zahlen'))
		const rows = order.filter(r => r < t.rows.length && nums.some(c => typeof values[r][c] === 'number')).slice(0, 60)
		if (!rows.length) return toast(tr('In den Zahlenspalten steht noch nichts'))
		const labels = rows.map(r => (label >= 0 ? show(values[r][label], t.columns[label]) : '') || tr('Zeile {n}', { n: r + 1 })).map(x => x.slice(0, 80))
		const series = nums.map(c => ({ name: t.columns[c].name.slice(0, 60) || letter(c), values: rows.map(r => typeof values[r][c] === 'number' ? values[r][c] * (t.columns[c].type === 'percent' ? 100 : 1) : null) }))
		const unit = nums.every(c => t.columns[c].type === 'money' && t.columns[c].currency === t.columns[nums[0]].currency) ? t.columns[nums[0]].currency : nums.every(c => t.columns[c].type === 'percent') ? '%' : ''
		ctx.post('/cards', { kind: 'chart', title: card.title || tr('Aus der Tabelle'), type: rows.length > 12 ? 'line' : 'column', unit, labels, series, ...(card.section ? { section: card.section } : {}), to: [{ id: card.id, label: tr('aus') }] })
			.then(out => out && toast(tr('Diagramm liegt jetzt neben der Tabelle')))
	}

	// ------------------------------------------------ Von außen

	function adopt(c) {
		waiting = null
		const next = { columns: c.columns, rows: c.rows, total: !!c.total }
		if (JSON.stringify(next) === JSON.stringify(t)) return
		t = clone(next)
		if (editing) {
			const { input, at } = editing
			editing = null
			draw()
			go(at.r, at.c)
			startEdit(input.value)
		} else draw()
	}
	el.update = c => {
		card = c
		if (pending) waiting = c
		else adopt(c)
	}
	// Esc beim Tippen bricht die Eingabe ab, nicht das ganze Fenster.
	queueMicrotask(() => {
		const d = el.closest('dialog')
		d?.addEventListener('cancel', e => { if (editing || menu) e.preventDefault() })
		d?.addEventListener('close', () => { if (editing) stopEdit(true); off.abort() })
	})
	draw()
	setTimeout(() => focusGrid(), 50)
	return el
}

// ---------------------------------------------------------------- Neue Tabellen

export const emptyTable = () => ({ kind: 'table', title: tr('Neue Tabelle'), columns: [{ name: tr('Was'), type: 'text' }, { name: tr('Zahl'), type: 'number' }, { name: tr('Notiz'), type: 'text' }], rows: Array.from({ length: 5 }, () => [null, null, null]) })
export const looksLikeTable = text => /\t/.test(text) && /\n./.test(text.trim())
