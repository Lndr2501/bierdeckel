// Tabellen wie in Excel: Spalten mit Art, Zellen mit Werten oder Formeln.
import { lang, LOCALE } from './i18n.js'
// Läuft im Browser und auf dem Server, deshalb ohne DOM. Formeln werden selbst gelesen, nie mit eval.

// Deutsch: 1,5 und 31.12.2026. Englisch: 1.5 und 2026-12-31, eindeutig für jedes Land.
// Der Server schreibt Tabellen für Agents in der Sprache des Bretts, deshalb geht die Sprache auch als Angabe.
const STYLE = {
	de: { locale: 'de-DE', decimal: ',', yes: 'WAHR', no: 'FALSCH', date: v => `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` },
	en: { locale: 'en-US', decimal: '.', yes: 'TRUE', no: 'FALSE', date: v => v, errors: { '#AUFWAND!': '#LIMIT!', '#WERT!': '#VALUE!', '#BEZUG!': '#REF!', '#ZAHL!': '#NUM!', '#ZIRKEL!': '#CIRCULAR!', '#FORMEL!': '#FORMULA!', '#NV': '#N/A' } },
}
const styleOf = l => l === lang ? { ...STYLE[l], locale: LOCALE } : STYLE[l] || STYLE.en
const DECIMAL = STYLE[lang].decimal

export const TYPES = ['text', 'number', 'money', 'percent', 'date', 'check', 'choice']
export const MAX = { cols: 30, rows: 1000, cell: 2000 }

export const letter = i => {
	let out = ''
	for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out
	return out
}
const colIndex = s => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
export const address = (r, c) => `${letter(c)}${r + 1}`
export function parseAddress(a) {
	const m = /^\$?([A-Za-z]{1,2})\$?(\d{1,4})$/.exec(String(a).trim())
	return m && Number(m[2]) > 0 ? { r: Number(m[2]) - 1, c: colIndex(m[1]) } : null
}

// ---------------------------------------------------------------- Fehler

export class Err {
	constructor(code) { this.code = code }
	toString() { return this.code }
}
// Rechenbudget pro Durchgang: Ein Blatt voller Formeln über ganze Spalten soll weder Server noch Browser lahmlegen.
const BUDGET = 2e6
let spent = 0
const E = { much: new Err('#AUFWAND!'), value: new Err('#WERT!'), div: new Err('#DIV/0!'), ref: new Err('#BEZUG!'), name: new Err('#NAME?'), num: new Err('#ZAHL!'), cycle: new Err('#ZIRKEL!'), syntax: new Err('#FORMEL!'), na: new Err('#NV') }
export const isErr = v => v instanceof Err

// ---------------------------------------------------------------- Formeln lesen

// Reihenfolge zählt: Funktionsname vor Zellbezug, Bezug vor Wahrheitswert.
const TOKEN = /\s*(?:([A-Za-zÄÖÜäöü_][A-Za-z0-9ÄÖÜäöüß_.]*)(?=\s*\()|(\$?[A-Za-z]{1,2}\$?\d{1,4}(?::\$?[A-Za-z]{1,2}\$?\d{1,4})?)(?![A-Za-z0-9_(])|(\$?[A-Za-z]{1,2}:\$?[A-Za-z]{1,2})(?![A-Za-z0-9_(])|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+)|"((?:[^"]|"")*)"|(TRUE|FALSE|WAHR|FALSCH)(?![A-Za-z0-9_(])|(<=|>=|<>|[-+*/^&=<>%(),;]))/y

function tokens(text) {
	const out = []
	TOKEN.lastIndex = 0
	while (TOKEN.lastIndex < text.length) {
		const at = TOKEN.lastIndex
		const m = TOKEN.exec(text)
		if (!m) {
			if (/^\s*$/.test(text.slice(at))) break
			throw E.syntax
		}
		const [, fn, ref, cols, number, string, bool, op] = m
		out.push(fn ? { t: 'fn', v: fn.toUpperCase(), at } : ref ? { t: 'ref', v: ref, at, end: TOKEN.lastIndex } : cols ? { t: 'cols', v: cols, at, end: TOKEN.lastIndex }
			: number ? { t: 'num', v: Number(number) } : string !== undefined ? { t: 'str', v: string.replaceAll('""', '"') }
			: bool ? { t: 'bool', v: /^(TRUE|WAHR)$/i.test(bool) } : { t: 'op', v: op })
	}
	return out
}

const cache = new Map()
export function parse(formula) {
	const hit = cache.get(formula)
	if (hit) return hit
	let tree
	try {
		tree = build(tokens(formula.slice(1)))
	} catch (e) {
		if (!(e instanceof Err)) throw e
		tree = { t: 'err', v: e }
	}
	if (cache.size > 5000) cache.clear()
	cache.set(formula, tree)
	return tree
}

function build(list) {
	let i = 0
	const peek = () => list[i], isOp = (...ops) => list[i]?.t === 'op' && ops.includes(list[i].v)
	const take = () => list[i++]
	const need = v => { if (!isOp(v)) throw E.syntax; i++ }
	const binary = (next, ops) => () => {
		let a = next()
		while (isOp(...ops)) a = { t: 'op', op: take().v, a, b: next() }
		return a
	}
	const primary = () => {
		const x = take()
		if (!x) throw E.syntax
		if (x.t === 'num' || x.t === 'str' || x.t === 'bool') return { t: 'val', v: x.v }
		if (x.t === 'ref') {
			const [a, b] = x.v.split(':').map(parseAddress)
			if (!a || (x.v.includes(':') && !b)) throw E.ref
			return b ? { t: 'range', r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) } : { t: 'ref', r: a.r, c: a.c }
		}
		if (x.t === 'cols') {
			const [a, b] = x.v.replaceAll('$', '').split(':').map(colIndex)
			return { t: 'range', r1: 0, c1: Math.min(a, b), r2: Infinity, c2: Math.max(a, b) }
		}
		if (x.t === 'fn') {
			need('(')
			const args = []
			if (!isOp(')')) {
				do args.push(isOp(';', ',', ')') ? { t: 'val', v: null } : expr())
				while (isOp(';', ',') && take())
			}
			need(')')
			return { t: 'fn', name: x.v, args }
		}
		if (x.t === 'op' && x.v === '(') {
			const inner = expr()
			need(')')
			return inner
		}
		throw E.syntax
	}
	const postfix = () => {
		let a = primary()
		while (isOp('%') && take()) a = { t: 'pct', a }
		return a
	}
	const unary = () => {
		if (isOp('-', '+')) return take().v === '-' ? { t: 'neg', a: unary() } : unary()
		return postfix()
	}
	const power = binary(unary, ['^'])
	const term = binary(power, ['*', '/'])
	const sum = binary(term, ['+', '-'])
	const concat = binary(sum, ['&'])
	const expr = binary(concat, ['=', '<>', '<', '>', '<=', '>='])
	const tree = expr()
	if (peek()) throw E.syntax
	return tree
}

// ---------------------------------------------------------------- Rechnen

const blank = v => v === null || v === undefined || v === ''
function toNumber(v) {
	if (isErr(v)) return v
	if (typeof v === 'number') return v
	if (typeof v === 'boolean') return v ? 1 : 0
	if (blank(v)) return 0
	const n = Number(String(v).trim())
	return Number.isFinite(n) ? n : E.value
}
const toText = v => blank(v) ? '' : typeof v === 'boolean' ? (v ? 'WAHR' : 'FALSCH') : typeof v === 'number' ? String(Math.round(v * 1e10) / 1e10) : String(v)
const toBool = v => isErr(v) ? v : typeof v === 'string' && !/^\s*-?\d/.test(v) ? (/^(true|wahr)$/i.test(v.trim()) ? true : /^(false|falsch|)$/i.test(v.trim()) ? false : E.value) : toNumber(v) !== 0
const finite = n => isErr(n) ? n : Number.isFinite(n) ? n : E.num

function compare(a, b) {
	const na = typeof a === 'number' || typeof a === 'boolean' || blank(a), nb = typeof b === 'number' || typeof b === 'boolean' || blank(b)
	if (na && nb) return Math.sign(toNumber(a) - toNumber(b))
	return toText(a).localeCompare(toText(b), LOCALE, { sensitivity: 'base' })
}

// Bedingung wie in ZÄHLENWENN: ">5", "<>erledigt", "=x", "x" oder eine Zahl.
function criterion(c) {
	if (typeof c !== 'string') return v => !blank(v) && compare(v, c) === 0
	const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c)
	const op = m[1] || '=', raw = m[2], n = Number(raw)
	const want = raw !== '' && Number.isFinite(n) ? n : /^(wahr|true)$/i.test(raw) ? true : /^(falsch|false)$/i.test(raw) ? false : raw
	return v => {
		if (isErr(v)) return false
		if (op === '=' && want === '') return blank(v)
		if (op === '<>' && want === '') return !blank(v)
		if (typeof want === 'number' && (typeof v !== 'number' && !(typeof v === 'string' && Number.isFinite(Number(v)) && v.trim() !== ''))) return op === '<>'
		if (typeof want === 'string' && op === '=' && /[*?]/.test(want)) return glob(want.toLowerCase().slice(0, 255), toText(v).toLowerCase())
		const d = compare(v, want)
		return { '=': d === 0, '<>': d !== 0, '<': d < 0, '>': d > 0, '<=': d <= 0, '>=': d >= 0 }[op]
	}
}

// Platzhalter wie in ZÄHLENWENN: * beliebig viel, ? ein Zeichen. Ohne RegExp, damit nichts endlos zurückspringt.
function glob(p, s) {
	let i = 0, j = 0, star = -1, mark = 0
	while (j < s.length) {
		spent++
		if (i < p.length && (p[i] === '?' || p[i] === s[j])) { i++; j++ }
		else if (i < p.length && p[i] === '*') { star = i++; mark = j }
		else if (star >= 0) { i = star + 1; j = ++mark }
		else return false
	}
	while (p[i] === '*') i++
	return i === p.length
}

const numbersOf = list => {
	const out = []
	for (const v of list) {
		if (isErr(v)) return v
		if (typeof v === 'number') out.push(v)
	}
	return out
}
const aggregate = fn => args => {
	const n = numbersOf(args.flat())
	return isErr(n) ? n : fn(n)
}
const round = (fn = Math.round) => ([x, d = 0]) => {
	x = toNumber(x)
	d = toNumber(d)
	if (isErr(x)) return x
	if (isErr(d)) return d
	const f = 10 ** Math.trunc(d)
	return finite(Math.sign(x) * fn(Math.abs(x) * f + 1e-9) / f)
}
const one = fn => ([x]) => {
	if (Array.isArray(x)) return E.value
	return fn(x)
}
const num1 = fn => one(x => {
	const n = toNumber(x)
	return isErr(n) ? n : finite(fn(n))
})
const pairs = (range, test, values = range) => range.flatMap((v, i) => test(v) ? [values[i]] : [])
const day = v => {
	const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(toText(v))
	return m ? Date.UTC(m[1], m[2] - 1, m[3]) / 864e5 : E.value
}

// Namen auf Deutsch und Englisch, wie in Excel.
const FUNCTIONS = {
	SUM: aggregate(n => n.reduce((a, b) => a + b, 0)),
	AVERAGE: aggregate(n => n.length ? n.reduce((a, b) => a + b, 0) / n.length : E.div),
	MIN: aggregate(n => n.length ? Math.min(...n) : 0),
	MAX: aggregate(n => n.length ? Math.max(...n) : 0),
	COUNT: args => args.flat().filter(v => typeof v === 'number').length,
	COUNTA: args => args.flat().filter(v => !blank(v)).length,
	COUNTBLANK: args => args.flat().filter(blank).length,
	PRODUCT: aggregate(n => n.reduce((a, b) => a * b, 1)),
	MEDIAN: aggregate(n => {
		if (!n.length) return E.num
		const s = [...n].sort((a, b) => a - b), m = s.length >> 1
		return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
	}),
	ROUND: round(), ROUNDUP: round(Math.ceil), ROUNDDOWN: round(Math.floor),
	ABS: num1(Math.abs), INT: num1(Math.floor), SQRT: num1(n => n < 0 ? NaN : Math.sqrt(n)),
	POWER: ([a, b]) => {
		a = toNumber(a)
		b = toNumber(b)
		return isErr(a) ? a : isErr(b) ? b : finite(a ** b)
	},
	MOD: ([a, b]) => {
		a = toNumber(a)
		b = toNumber(b)
		return isErr(a) ? a : isErr(b) ? b : b === 0 ? E.div : a - b * Math.floor(a / b)
	},
	IF: ([test, yes = true, no = false]) => {
		const b = toBool(test)
		return isErr(b) ? b : b ? yes : no
	},
	IFERROR: ([v, other]) => isErr(v) ? other : v,
	AND: args => {
		const b = args.flat().filter(v => !blank(v)).map(toBool)
		return b.find(isErr) || b.every(Boolean)
	},
	OR: args => {
		const b = args.flat().filter(v => !blank(v)).map(toBool)
		return b.find(isErr) || b.some(Boolean)
	},
	NOT: one(v => {
		const b = toBool(v)
		return isErr(b) ? b : !b
	}),
	SUMIF: ([range, c, sums]) => FUNCTIONS.SUM([pairs([range].flat(), criterion(c), sums ? [sums].flat() : [range].flat())]),
	COUNTIF: ([range, c]) => [range].flat().filter(criterion(c)).length,
	AVERAGEIF: ([range, c, values]) => FUNCTIONS.AVERAGE([pairs([range].flat(), criterion(c), values ? [values].flat() : [range].flat())]),
	CONCAT: args => {
		const all = args.flat()
		return all.find(isErr) || all.map(toText).join('')
	},
	LEN: one(v => isErr(v) ? v : toText(v).length),
	UPPER: one(v => isErr(v) ? v : toText(v).toUpperCase()),
	LOWER: one(v => isErr(v) ? v : toText(v).toLowerCase()),
	TODAY: () => new Date().toISOString().slice(0, 10),
	DAYS: ([end, start]) => {
		const a = day(end), b = day(start)
		return isErr(a) ? a : isErr(b) ? b : a - b
	},
	// Sucht in der ersten Spalte des Bereichs. Ohne 4. Angabe oder mit WAHR: der größte Wert, der nicht größer ist.
	VLOOKUP: ([want, , col, approx = true], grid) => {
		if (!grid) return E.value
		const k = toNumber(col)
		if (isErr(k) || k < 1 || k > grid[0]?.length) return E.ref
		const exact = !toBool(approx)
		let hit = -1
		for (let r = 0; r < grid.length; r++) {
			const d = compare(grid[r][0], want)
			if (d === 0) { hit = r; break }
			if (!exact && d < 0 && !blank(grid[r][0])) hit = r
		}
		return hit < 0 ? E.na : grid[hit][k - 1] ?? null
	},
}
const NAMES = {
	SUMME: 'SUM', MITTELWERT: 'AVERAGE', ANZAHL: 'COUNT', ANZAHL2: 'COUNTA', ANZAHLLEEREZELLEN: 'COUNTBLANK', PRODUKT: 'PRODUCT', RUNDEN: 'ROUND', AUFRUNDEN: 'ROUNDUP', ABRUNDEN: 'ROUNDDOWN',
	GANZZAHL: 'INT', WURZEL: 'SQRT', POTENZ: 'POWER', REST: 'MOD', WENN: 'IF', WENNFEHLER: 'IFERROR', UND: 'AND', ODER: 'OR', NICHT: 'NOT', SUMMEWENN: 'SUMIF',
	'ZÄHLENWENN': 'COUNTIF', MITTELWERTWENN: 'AVERAGEIF', VERKETTEN: 'CONCAT', 'LÄNGE': 'LEN', GROSS: 'UPPER', KLEIN: 'LOWER', HEUTE: 'TODAY', TAGE: 'DAYS', SVERWEIS: 'VLOOKUP', AVG: 'AVERAGE', CONCATENATE: 'CONCAT',
}
export const FUNCTION_NAMES = Object.keys(FUNCTIONS)
const LAZY = new Set(['IF', 'IFERROR'])

// Rechnet alle Zellen aus. Ergebnis: values[r][c] mit Zahl, Text, Wahrheitswert, null oder Err.
export function compute(t) {
	const rows = t.rows || [], width = t.columns.length
	const values = rows.map(r => new Array(width))
	const state = rows.map(() => new Uint8Array(width)) // 0 offen, 1 läuft, 2 fertig
	let depth = 0
	spent = 0
	const cell = (r, c) => {
		if (r < 0 || c < 0 || c >= width) return E.ref
		if (r >= rows.length) return null
		if (state[r][c] === 2) return values[r][c]
		if (state[r][c] === 1) return E.cycle
		const raw = rows[r][c]
		if (typeof raw !== 'string' || raw[0] !== '=') {
			state[r][c] = 2
			return values[r][c] = raw ?? null
		}
		state[r][c] = 1
		let v
		if (++depth > 1500) v = E.cycle
		else if (spent > BUDGET) v = E.much
		else {
			try {
				v = run(parse(raw))
				if (Array.isArray(v)) v = E.value
				if (v === null || v === undefined) v = 0
				if (typeof v === 'number') v = finite(v)
			} catch (e) {
				if (e instanceof RangeError) v = E.cycle
				else throw e
			}
		}
		depth--
		state[r][c] = 2
		return values[r][c] = v
	}
	const area = n => {
		const out = []
		for (let r = n.r1; r <= Math.min(n.r2, rows.length - 1); r++) {
			const line = []
			spent += n.c2 - n.c1 + 1
			if (spent > BUDGET) return [[E.much]]
			for (let c = n.c1; c <= n.c2; c++) line.push(cell(r, c))
			out.push(line)
		}
		return out
	}
	const run = n => {
		switch (n.t) {
			case 'val': return n.v
			case 'err': return n.v
			case 'ref': return cell(n.r, n.c)
			case 'range': return n.c2 >= width ? E.ref : area(n).flat()
			case 'neg': {
				const v = toNumber(run(n.a))
				return isErr(v) ? v : -v
			}
			case 'pct': {
				const v = toNumber(run(n.a))
				return isErr(v) ? v : v / 100
			}
			case 'fn': {
				const name = NAMES[n.name] || n.name, fn = FUNCTIONS[name]
				if (!fn) return E.name
				if (LAZY.has(name)) {
					const first = run(n.args[0] || { t: 'val', v: null })
					if (name === 'IFERROR') return isErr(first) ? run(n.args[1] || { t: 'val', v: 0 }) : first
					const b = toBool(Array.isArray(first) ? E.value : first)
					if (isErr(b)) return b
					const pick = n.args[b ? 1 : 2]
					return pick ? run(pick) : b
				}
				const grid = name === 'VLOOKUP' && n.args[1]?.t === 'range' ? (n.args[1].c2 >= width ? null : area(n.args[1])) : undefined
				const args = n.args.map(run)
				if (spent > BUDGET && args.flat().includes(E.much)) return E.much
				return fn(args, grid)
			}
			case 'op': {
				const a = run(n.a), b = run(n.b)
				if (Array.isArray(a) || Array.isArray(b)) return E.value
				if (isErr(a)) return a
				if (isErr(b)) return b
				if (n.op === '&') return toText(a) + toText(b)
				if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
					const d = compare(a, b)
					return { '=': d === 0, '<>': d !== 0, '<': d < 0, '>': d > 0, '<=': d <= 0, '>=': d >= 0 }[n.op]
				}
				const x = toNumber(a), y = toNumber(b)
				if (isErr(x)) return x
				if (isErr(y)) return y
				if (n.op === '/' && y === 0) return E.div
				return finite({ '+': x + y, '-': x - y, '*': x * y, '/': x / y, '^': x ** y }[n.op])
			}
		}
		return E.syntax
	}
	for (let r = 0; r < rows.length; r++) for (let c = 0; c < width; c++) cell(r, c)
	return values
}

// Summenzeile: Zahlen addieren, Prozente mitteln, Häkchen zählen.
export function totals(t, values) {
	return t.columns.map((col, c) => {
		const list = values.map(r => r[c])
		if (col.type === 'number' || col.type === 'money') {
			const n = numbersOf(list)
			return isErr(n) ? n : n.reduce((a, b) => a + b, 0)
		}
		if (col.type === 'percent') {
			const n = numbersOf(list)
			return isErr(n) ? n : n.length ? n.reduce((a, b) => a + b, 0) / n.length : null
		}
		if (col.type === 'check') return `${list.filter(v => v === true).length}/${list.length}`
		return null
	})
}

// ---------------------------------------------------------------- Zeilen und Spalten verschieben

// Passt Bezüge an, wenn Zeilen oder Spalten eingefügt (delta > 0) oder gelöscht (delta < 0) werden.
export function shiftFormula(formula, axis, at, delta) {
	if (typeof formula !== 'string' || formula[0] !== '=') return formula
	let list
	try {
		list = tokens(formula.slice(1))
	} catch {
		return formula
	}
	const body = formula.slice(1)
	let out = '', last = 0
	const k = -delta
	// Einzelne Bezüge in gelöschten Zeilen gehen kaputt. Bereiche schrumpfen oder wachsen mit.
	const one = n => n < at ? n : delta < 0 && n < at + k ? null : n + delta
	const edge = (n, end) => n < at ? n : delta > 0 ? n + delta : n < at + k ? (end ? at - 1 : at) : n - k
	for (const x of list) {
		if (x.t !== 'ref' && x.t !== 'cols') continue
		const raw = body.slice(x.at, x.end), text = raw.trim(), lead = raw.length - raw.trimStart().length
		const parts = text.split(':'), span = parts.length === 2
		const at2 = parts.map(p => {
			const m = /^(\$?)([A-Za-z]{1,2})(\$?)(\d{1,4})?$/.exec(p)
			return { a: m[1], c: colIndex(m[2]), b: m[3], r: m[4] ? Number(m[4]) - 1 : null }
		})
		let gone = false
		at2.forEach((p, i) => {
			const key = axis === 'col' ? 'c' : 'r'
			if (p[key] === null) return
			const n = span ? edge(p[key], i === 1) : one(p[key])
			if (n === null) gone = true
			else p[key] = n
		})
		if (span && (at2[1].c < at2[0].c || (at2[0].r !== null && at2[1].r < at2[0].r))) gone = true
		out += body.slice(last, x.at + lead) + (gone ? '#BEZUG!' : at2.map(p => `${p.a}${letter(p.c)}${p.b}${p.r === null ? '' : p.r + 1}`).join(':'))
		last = x.end
	}
	return `=${out}${body.slice(last)}`
}

// Verschiebt Bezüge ohne $ um dr Zeilen und dc Spalten, wie beim Kopieren einer Formel in Excel.
export function moveFormula(formula, dr, dc) {
	if (typeof formula !== 'string' || formula[0] !== '=' || (!dr && !dc)) return formula
	let list
	try {
		list = tokens(formula.slice(1))
	} catch {
		return formula
	}
	const body = formula.slice(1)
	let out = '', last = 0
	for (const x of list) {
		if (x.t !== 'ref' && x.t !== 'cols') continue
		const raw = body.slice(x.at, x.end), lead = raw.length - raw.trimStart().length
		let gone = false
		const parts = raw.trim().split(':').map(p => {
			const m = /^(\$?)([A-Za-z]{1,2})(\$?)(\d{1,4})?$/.exec(p)
			const c = m[1] ? colIndex(m[2]) : colIndex(m[2]) + dc
			const r = m[4] === undefined ? null : m[3] ? Number(m[4]) - 1 : Number(m[4]) - 1 + dr
			if (c < 0 || (r !== null && r < 0)) gone = true
			return `${m[1]}${letter(Math.max(0, c))}${m[3]}${r === null ? '' : r + 1}`
		})
		out += body.slice(last, x.at + lead) + (gone ? '#BEZUG!' : parts.join(':'))
		last = x.end
	}
	return `=${out}${body.slice(last)}`
}

// So steht ein gespeicherter Wert im Eingabefeld: deutsch geschrieben, ohne Tausenderpunkte.
export function editText(raw, col) {
	if (raw === null || raw === undefined) return ''
	if (typeof raw === 'boolean') return raw ? 'x' : ''
	if (typeof raw === 'number') {
		const n = col.type === 'percent' ? raw * 100 : raw
		const text = String(Math.round(n * 1e10) / 1e10).replace('.', DECIMAL)
		return col.type === 'percent' ? `${text} %` : text
	}
	if (col.type === 'date' && /^\d{4}-\d\d-\d\d$/.test(raw)) return STYLE[lang].date(raw)
	return String(raw)
}

// ---------------------------------------------------------------- Ein- und Ausgabe

// Zahl aus Text, wie Menschen sie tippen: "1.234,50 €", "1,5", "12 %", "-3".
export function readNumber(text) {
	let s = String(text).trim().replace(/[\s ']/g, '')
	const pct = /%$/.test(s)
	const money = /^-?(€|\$|£|CHF|EUR|USD|GBP)|(€|\$|£|CHF|EUR|USD|GBP)$/i.exec(s)
	s = s.replace(/%$/, '').replace(/^(-?)(€|\$|£|CHF|EUR|USD|GBP)/i, '$1').replace(/(€|\$|£|CHF|EUR|USD|GBP)$/i, '').replace(/[.,]-$/, '')
	if (!/^[-+]?[\d.,]*\d[\d.,]*$/.test(s) && !/^[-+]?\d*[.,]?\d+(e[-+]?\d+)?$/i.test(s)) return null
	const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.')
	if (comma >= 0 && dot >= 0) s = comma > dot ? s.replaceAll('.', '').replace(',', '.') : s.replaceAll(',', '')
	else if (comma >= 0) s = (lang === 'de' ? /^[-+]?\d{1,3}(,\d{3}){2,}$/ : /^[-+]?\d{1,3}(,\d{3})+$/).test(s) ? s.replaceAll(',', '') : s.replace(',', '.')
	else if (dot >= 0 && /^[-+]?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replaceAll('.', '')
	const n = Number(s)
	if (!Number.isFinite(n)) return null
	const currency = money && ({ '€': 'EUR', $: 'USD', '£': 'GBP' }[money[1] || money[2]] || (money[1] || money[2]).toUpperCase())
	return { value: pct ? n / 100 : n, pct, currency }
}

export function readDate(text) {
	const s = String(text).trim()
	if (/^\d{4}-\d\d-\d\d$/.test(s)) return s
	const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?$/.exec(s)
	if (!m) return null
	const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : new Date().getFullYear()
	const d = new Date(Date.UTC(y, m[2] - 1, m[1]))
	return d.getUTCDate() === Number(m[1]) ? d.toISOString().slice(0, 10) : null
}

// Was in eine Zelle getippt oder eingefügt wurde, passend zur Spalte.
export function readInput(text, col) {
	if (typeof text !== 'string') return text ?? null
	const s = text.trim()
	if (s === '') return col.type === 'check' ? false : null
	if (s[0] === '=') return s.slice(0, MAX.cell)
	if (col.type === 'number' || col.type === 'money' || col.type === 'percent') {
		const n = readNumber(s)
		if (n) return col.type === 'percent' && !n.pct ? n.value / 100 : n.value
	}
	if (col.type === 'date') return readDate(s) || s.slice(0, MAX.cell)
	if (col.type === 'check') return /^(x|ja|yes|1|true|wahr|✓|✔)$/i.test(s)
	return s.slice(0, MAX.cell)
}

// Rät die Art einer Spalte aus ihren Werten, z. B. beim Einfügen aus Excel.
export function guessColumn(name, values) {
	const filled = values.filter(v => v !== null && v !== undefined && String(v).trim() !== '')
	const col = { name, type: 'text' }
	if (!filled.length) return col
	if (filled.every(v => typeof v === 'boolean' || /^(x|✓|✔|ja|nein|true|false|wahr|falsch)$/i.test(String(v).trim()))) {
		if (filled.some(v => typeof v === 'boolean' || /^(x|✓|✔|true|wahr)$/i.test(String(v).trim()))) return { ...col, type: 'check' }
	}
	if (filled.every(v => typeof v === 'string' && readDate(v))) return { ...col, type: 'date' }
	const nums = filled.map(v => typeof v === 'number' ? { value: v } : typeof v === 'string' && v.trim()[0] !== '=' ? readNumber(v) : null)
	if (nums.every(Boolean)) {
		if (nums.some(n => n.currency)) return { ...col, type: 'money', currency: nums.find(n => n.currency).currency }
		if (nums.every(n => n.pct)) return { ...col, type: 'percent' }
		return { ...col, type: 'number' }
	}
	const distinct = [...new Set(filled.map(v => String(v).trim()))]
	if (filled.length >= 4 && distinct.length <= 6 && distinct.length < filled.length / 1.5 && distinct.every(v => v.length <= 24)) return { ...col, type: 'choice', options: distinct }
	return col
}

// Text aus Excel oder einer CSV-Datei: Tabulator, Semikolon oder Komma, Anführungszeichen wie in CSV.
export function readDelimited(text) {
	const sample = text.slice(0, 2000)
	const sep = sample.includes('\t') ? '\t' : (sample.match(/;/g) || []).length >= (sample.match(/,/g) || []).length && sample.includes(';') ? ';' : ','
	const rows = [[]]
	let cell = '', quoted = false
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (quoted) {
			if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
			else if (ch === '"') quoted = false
			else cell += ch
		} else if (ch === '"' && cell === '') quoted = true
		else if (ch === sep) { rows.at(-1).push(cell); cell = '' }
		else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && text[i + 1] === '\n') i++
			rows.at(-1).push(cell)
			cell = ''
			rows.push([])
		} else cell += ch
	}
	rows.at(-1).push(cell)
	while (rows.length && rows.at(-1).every(v => v === '')) rows.pop()
	return rows
}

// Macht aus Zeilen mit Kopfzeile eine Tabelle.
export function tableFrom(grid) {
	const width = Math.min(MAX.cols, Math.max(...grid.map(r => r.length)))
	const head = grid[0].slice(0, width), body = grid.slice(1, MAX.rows + 1)
	const columns = Array.from({ length: width }, (_, c) => guessColumn(String(head[c] ?? '').trim() || letter(c), body.map(r => r[c])))
	return { columns, rows: body.map(r => columns.map((col, c) => readInput(String(r[c] ?? ''), col))) }
}

const csvCell = v => /[";,\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v
export const toCsv = (t, values) => [t.columns.map(c => csvCell(c.name)), ...values.map(r => r.map((v, c) => csvCell(show(v, t.columns[c], true))))].map(r => r.join(lang === 'de' ? ';' : ',')).join('\r\n')

const nf = new Map()
let style = styleOf(lang)
const fmt = (key, opts) => {
	key = `${style.locale}${key}`
	if (!nf.has(key)) nf.set(key, new Intl.NumberFormat(style.locale, opts))
	return nf.get(key)
}
// So steht der Wert in der Zelle. plain: ohne Tausenderpunkte, für CSV.
export function show(v, col = { type: 'text' }, plain = false, l = lang) {
	style = styleOf(l)
	if (isErr(v)) return style.errors?.[v.code] ?? v.code
	if (v === null || v === undefined || v === '') return ''
	if (typeof v === 'boolean') return col.type === 'check' && !plain ? (v ? '✓' : '') : v ? style.yes : style.no
	if (typeof v === 'number') {
		const digits = col.digits ?? null
		if (col.type === 'money') {
			try {
				return fmt(`m${col.currency}${digits}${plain}`, { style: 'currency', currency: col.currency || 'EUR', useGrouping: !plain, ...(digits !== null ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {}) }).format(v)
			} catch {
				return fmt(`n2${plain}`, { maximumFractionDigits: 2, useGrouping: !plain }).format(v)
			}
		}
		if (col.type === 'percent') return fmt(`p${digits}${plain}`, { style: 'percent', maximumFractionDigits: digits ?? 1, minimumFractionDigits: digits ?? 0, useGrouping: !plain }).format(v)
		if (Math.abs(v) >= 1e15 || (v !== 0 && Math.abs(v) < 1e-6)) return v.toExponential(3).replace('.', style.decimal)
		return fmt(`n${digits}${plain}`, { maximumFractionDigits: digits ?? (Math.abs(v) < 1 ? 4 : 2), minimumFractionDigits: digits ?? 0, useGrouping: !plain }).format(v)
	}
	if (col.type === 'date' && /^\d{4}-\d\d-\d\d$/.test(v)) return style.date(v)
	return String(v)
}
