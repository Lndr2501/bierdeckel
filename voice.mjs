// Stimme für den Film: Aus Karten werden gesprochene Sätze, aus Sätzen über den Sprechdienst (voice/) eine MP3.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

const SERVICE = (process.env.VOICE_URL || '').replace(/\/$/, '')
const CACHE = path.join(os.tmpdir(), 'bierdeckel-stimme')
const CACHE_MAX = 200 * 1024 * 1024
const WAITING_MAX = 12

export const VOICES = SERVICE ? [
	{ id: 'F1', name: 'Nora' }, { id: 'M1', name: 'Jonas' }, { id: 'F4', name: 'Mila' }, { id: 'M3', name: 'Emil' }, { id: 'F3', name: 'Ida' },
	{ id: 'M4', name: 'Theo' }, { id: 'F2', name: 'Jule' }, { id: 'M5', name: 'Henri' }, { id: 'F5', name: 'Marta' }, { id: 'M2', name: 'Paul' },
] : []

// ---------------------------------------------------------------- Was gesagt wird

// Markdown weg, Listenpunkte werden Sätze, Tabellen und Code liest niemand vor.
function plain(md) {
	return String(md || '')
		.replace(/```[\s\S]*?(```|$)/g, '\n')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/https?:\/\/\S+/g, '')
		.split('\n').filter(l => !/^\s*\|/.test(l) && !/^\s*[-*_]{3,}\s*$/.test(l))
		.map(l => l.replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/^\[[ x]\]\s*/i, '').replace(/[*`~]|\b_|_\b/g, '').trim())
		.filter(Boolean).map(l => end(l[0].toUpperCase() + l.slice(1))).join(' ')
}
const end = t => /[.!?:…]["“”)]*$/.test(t) ? t.replace(/:$/, '.') : `${t}.`
// Nach Abkürzungen und „3.“ ist der Satz nicht zu Ende.
const sentences = t => t.match(/.+?(?<!\b(?:Kl|ca|Nr|max|min|mind|inkl|evtl|ggf|bzw|[A-Za-z]|\d{1,2})\.?)[.!?…]["“”)]*(?=\s+["„(]?[A-ZÄÖÜ0-9]|$)|.+$/g)?.map(x => x.trim()) || []
function brief(md, max) {
	let out = ''
	for (const x of sentences(plain(md))) {
		if (out && out.length + x.length > max) break
		out += `${out && ' '}${x}`
	}
	return out.length > max * 1.6 ? `${out.slice(0, max).replace(/\s+\S*$/, '')}.` : out
}
const and = l => l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} und ${l.at(-1)}`
const nr = v => String(v).replace('.', ',')

// Hat der Agent "speak" geschrieben, gilt das. Sonst erzählt das Brett selbst, was auf der Karte zu sehen ist.
export function narrate(c) {
	if (c.speak) return c.speak
	const head = c.title ? [end(plain(c.title).replace(/\.$/, '') || c.title)] : []
	const say = (...more) => [...head, ...more].filter(Boolean).join(' ')
	if (c.kind === 'options') {
		const tip = c.options.find(o => o.recommended)
		if (c.decided != null) return say(`Entschieden ist: ${end(c.options[c.decided].title)}`)
		return say(`Zur Wahl ${c.options.length > 1 ? 'stehen' : 'steht'}: ${end(and(c.options.map(o => plain(o.title).replace(/\.$/, ''))))}`, tip && `Mein Tipp ist: ${end(tip.title)}`, tip?.pros[0] && brief(tip.pros[0], 120))
	}
	if (c.kind === 'question') return say(brief(c.text, 220))
	if (c.kind === 'stats') return say(...c.stats.slice(0, 4).map(x => end(`${x.value} ${x.label}`)))
	if (c.kind === 'chart' && c.data) {
		const top = c.data.reduce((a, b) => b.value > a.value ? b : a)
		return say(c.data.length > 1 && `Ganz vorn liegt ${top.label} mit ${nr(top.value)} ${c.unit || ''}`.trim() + '.', brief(c.text, 160))
	}
	if (c.kind === 'matrix') {
		const top = c.items.filter(i => i.highlight).map(i => i.label)
		return say(`Eingeordnet nach ${c.axes.x} und ${c.axes.y}.`, top.length && `Am meisten spricht für ${end(and(top))}`)
	}
	if (c.kind === 'mindmap') return say(`Dazu gehören ${end(and(c.root.children.slice(0, 6).map(x => x.text)))}`)
	if (c.kind === 'steps') {
		const done = c.steps.filter(x => x.status === 'done').length
		const next = c.steps.find(x => x.status === 'doing') || c.steps.find(x => x.status === 'open')
		return say(done === c.steps.length ? 'Alles davon ist erledigt.' : done ? `${done} von ${c.steps.length} Schritten ${done === 1 ? 'ist' : 'sind'} erledigt.` : '', next && `Als Nächstes: ${brief(next.text, 140)}`)
	}
	return say(brief(c.text, c.title ? 260 : 320)) || (c.kind === 'image' ? 'Ein Bild dazu.' : '')
}

export const intro = b => [end(b.title), brief(b.goal, 240)].filter(Boolean).join(' ')

// ---------------------------------------------------------------- Wie es gesagt wird

const ONES = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn']
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig']
// last: Am Ende heißt es „eins“, davor „ein“ (einundzwanzig, einhundert).
export function words(n, last = true) {
	if (n === 1 && !last) return 'ein'
	if (n < 20) return ONES[n]
	if (n < 100) return (n % 10 ? `${words(n % 10, false)}und` : '') + TENS[Math.floor(n / 10)]
	if (n < 1000) return `${words(Math.floor(n / 100), false)}hundert${n % 100 ? words(n % 100) : ''}`
	if (n < 1e6) return `${words(Math.floor(n / 1000), false)}tausend${n % 1000 ? words(n % 1000) : ''}`
	if (n < 1e9) return `${n < 2e6 ? 'eine Million' : `${words(Math.floor(n / 1e6), false)} Millionen`}${n % 1e6 ? ` ${words(n % 1e6)}` : ''}`
	return String(n).split('').map(d => ONES[d]).join(' ')
}
// Zu Beginn sagt niemand „ein“: hundertzwanzig, tausendvierhundert.
const say = (n, last) => words(n, last).replace(/^ein(?=hundert|tausend)/, '')
const year = n => n >= 1100 && n < 2000 ? `${words(Math.floor(n / 100), false)}hundert${n % 100 ? words(n % 100) : ''}` : say(n)
const UNITS = { '€': 'Euro', EUR: 'Euro', ct: 'Cent', '%': 'Prozent', kWh: 'Kilowattstunden', Wh: 'Wattstunden', kW: 'Kilowatt', W: 'Watt', V: 'Volt', mA: 'Milliampere', Ah: 'Amperestunden', A: 'Ampere', km: 'Kilometer', cm: 'Zentimeter', mm: 'Millimeter', m: 'Meter', kg: 'Kilo', g: 'Gramm', l: 'Liter', L: 'Liter', ml: 'Milliliter', '°C': 'Grad', '°': 'Grad', h: 'Stunden', min: 'Minuten', Min: 'Minuten', s: 'Sekunden', ms: 'Millisekunden', TB: 'Terabyte', GB: 'Gigabyte', MB: 'Megabyte', KB: 'Kilobyte', kB: 'Kilobyte', GHz: 'Gigahertz', MHz: 'Megahertz', Hz: 'Hertz', PS: 'PS', 'km/h': 'Kilometer pro Stunde', 'm²': 'Quadratmeter', 'm³': 'Kubikmeter' }
const UNIT = Object.keys(UNITS).sort((a, b) => b.length - a.length).join('|')
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']
const SHORT = [[/\bz\. ?B\./g, 'zum Beispiel'], [/\bd\. ?h\./g, 'das heißt'], [/\bu\. ?a\./g, 'unter anderem'], [/\bca\.(?= )/g, 'circa'], [/\bbzw\./g, 'beziehungsweise'], [/\bggf\./g, 'gegebenenfalls'], [/\binkl\./g, 'inklusive'], [/\bevtl\./g, 'eventuell'], [/\busw\./g, 'und so weiter'], [/\bvs\.?(?= )/g, 'gegen'], [/\bmax\.(?= )/g, 'maximal'], [/\bmind\.(?= )/g, 'mindestens'], [/\bNr\.(?= )/g, 'Nummer'], [/\bKl\.(?= ?\d)/g, 'Klemme'], [/\bLTE\b/g, 'El-Te-E'], [/\bmm\b(?<!\d ?mm)/g, 'Millimeter'], [/\bcm\b(?<!\d ?cm)/g, 'Zentimeter'], [/\bSQLite\b/g, 'S-Q-Lite']]
const ordinal = n => n === 1 ? 'erster' : n === 3 ? 'dritter' : n === 7 ? 'siebter' : n === 8 ? 'achter' : `${words(n)}${n < 20 ? 'ter' : 'ster'}`

// Die Stimme verhaspelt sich bei Ziffern und Zeichen. Deshalb bekommt sie nur Wörter.
export function spoken(text) {
	let t = ` ${text} `
	for (const [a, b] of SHORT) t = t.replace(a, b)
	t = t.replace(/\b(Jan|Feb|Mär|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Nov|Dez)\b\.?/g, m => MONTHS.find(x => x.startsWith(m.slice(0, 3))))
	t = t.replace(/\s*\(\s*|\s*\)(?=\s*\S)|\s+·\s+/g, ', ').replace(/\p{Extended_Pictographic}|️|‍/gu, ' ')
		.replace(/\s*(→|⇒|->|=>)\s*/g, ', dann ').replace(/\s*[–—]\s*(?=\d)/g, (m, i, all) => /\d\s*$/.test(all.slice(0, i)) ? ' bis ' : ' ').replace(/(\d)\s*-\s*(?=\d)/g, '$1 bis ')
		.replace(/\s[–—]\s/g, ', ').replace(/\s*&\s*/g, ' und ').replace(/[~≈]\s*(?=\d)/g, 'etwa ').replace(/±\s*/g, 'plus minus ').replace(/(\d)\s*[×x]\s*(?=\S)/g, '$1 mal ').replace(/\s\+\s*/g, ' plus ').replace(/\s[-−](?=\d)/g, ' minus ')
		.replace(/\s=\s/g, ' heißt ').replace(/[<≤]\s*(?=\d)/g, 'unter ').replace(/[>≥]\s*(?=\d)/g, 'über ')
	t = t.replace(/\b(\d{1,2}):(\d{2})\b(?:\s*Uhr)?/g, (m, a, b) => +a < 25 && +b < 60 ? `${words(+a, false)} Uhr${+b ? ` ${words(+b)}` : ''}` : m)
		.replace(/\b(\d{1,2})\.\s?(\d{1,2})\.(?:\s?(\d{4})\b)?/g, (m, d, mo, y) => +d && +d < 32 && +mo && +mo < 13 ? `${ordinal(+d)} ${MONTHS[mo - 1]}${y ? ` ${year(+y)}` : ''}${y ? '' : /\.$/.test(m) ? '' : '.'}` : m)
		.replace(/\b(\d{1,2})\.\s(?=(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\b)/g, (m, d) => `${ordinal(+d)} `)
	t = t.replace(/\b([Aa]m|[Vv]om|[Zz]um|[Bb]is|[Dd]en|[Dd]em|[Aa]b|[Ss]eit|[Ii]m) (\p{L}+(?:ter|tter))(?= (?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember))/gu, (m, a, b) => `${a} ${b.replace(/r$/, 'n')}`)
		.replace(/(\d)-([VWA])-(?=\p{L})/gu, (m, a, u) => `${a} ${u} `)
	// 14,90 € → vierzehn Euro neunzig
	t = t.replace(/(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})\s*(?:€|EUR\b|Euro\b)/g, (m, a, b) => `${say(+a.replace(/\./g, ''), false)} Euro${+b ? ` ${words(+b)}` : ''}`)
	const number = (a, b, free) => {
		const n = +a.replace(/\./g, '')
		if (b) return `${say(n)} Komma ${b.split('').map(d => ONES[d]).join(' ')}`
		return /^(1[1-9]|20)\d\d$/.test(a) && free ? year(n) : say(n, free !== 'unit')
	}
	t = t.replace(new RegExp(`(?<![\\p{L}\\d])(\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,(\\d+))?\\s*(${UNIT})(?![\\p{L}\\d²³])`, 'gu'), (m, a, b, u) => `${number(a, b, b ? false : 'unit')} ${UNITS[u]}`)
	// ESP32, A7670E: Buchstaben und Zahl getrennt, lange Nummern in Zweiergruppen.
	t = t.replace(/(?<=\p{L}|\p{L}-)(\d+)|(\d+)(?=\p{L})/gu, d => ` ${d.length > 3 ? d.match(/.{1,2}/g).map(x => words(+x)).join(' ') : say(+d)} `).replace(/ -(?=\p{L})/gu, '-').replace(/(\p{L})- (?=\d|\p{L})/gu, '$1 ')
		.replace(/(\d)\.(?=\d{1,2}(?!\d))/g, '$1 Punkt ').replace(/(?<![\d,.])1 (?=\p{Lu})/gu, 'ein ')
	t = t.replace(/(\d{1,3}(?:\.\d{3})+(?!\d)|\d+)(?:,(\d+))?/g, (m, a, b) => number(a, b, true)).replace(/%/g, ' Prozent').replace(/€/g, ' Euro').replace(/°C?/g, ' Grad')
	return t.replace(/(\p{L})\s*\/\s*(?=\p{L})/gu, '$1 oder ').replace(/[„“”"«»()[\]{}|*_#<>\\/^`]/g, ' ').replace(/\s+([.,!?;:])/g, '$1').replace(/,(?:\s*,)+/g, ',').replace(/,\s*(?=[.!?:;])/g, '').replace(/([.!?:])\s*,/g, '$1').replace(/([.!?])\s*[.,](?!\p{L})/gu, '$1').replace(/\s+/g, ' ').trim()
}

// ---------------------------------------------------------------- Sprechen

const running = new Map()
let size = null

// Antwort: {audio: Buffer, seconds}. Dieselben Sätze werden nur einmal gerechnet.
export function speak(text, voice) {
	const say = spoken(text).slice(0, 1800)
	const id = createHash('sha256').update(`1|${voice}|${say}`).digest('hex').slice(0, 32)
	if (!running.has(id)) {
		if (running.size >= WAITING_MAX) return Promise.reject(new Error('zu viel auf einmal'))
		running.set(id, make(id, say, voice).finally(() => running.delete(id)))
	}
	return running.get(id)
}

async function make(id, text, voice) {
	const file = path.join(CACHE, `${id}.mp3`), info = path.join(CACHE, `${id}.txt`)
	try {
		const audio = fs.readFileSync(file)
		return { audio, seconds: Number(fs.readFileSync(info, 'utf8')) }
	} catch {}
	const r = await fetch(`${SERVICE}/speak`, { method: 'POST', body: JSON.stringify({ text, voice, speed: 1 }), signal: AbortSignal.timeout(60000) })
	if (!r.ok) throw new Error(`Sprechdienst antwortet mit ${r.status}`)
	const audio = Buffer.from(await r.arrayBuffer()), seconds = Number(r.headers.get('x-seconds'))
	try {
		fs.mkdirSync(CACHE, { recursive: true })
		fs.writeFileSync(info, String(seconds))
		fs.writeFileSync(file, audio)
		tidy(audio.length)
	} catch (e) { console.error('Stimme nicht gemerkt:', e.message) }
	return { audio, seconds }
}

// Wird der Vorrat zu groß, fliegt das Älteste raus.
function tidy(added) {
	if (size !== null && (size += added) < CACHE_MAX) return
	const all = fs.readdirSync(CACHE).filter(f => f.endsWith('.mp3')).map(f => ({ f, ...fs.statSync(path.join(CACHE, f)) })).sort((a, b) => a.mtimeMs - b.mtimeMs)
	size = all.reduce((n, x) => n + x.size, 0)
	while (size > CACHE_MAX * 0.7 && all.length) {
		const x = all.shift()
		size -= x.size
		fs.rmSync(path.join(CACHE, x.f), { force: true })
		fs.rmSync(path.join(CACHE, x.f.replace('.mp3', '.txt')), { force: true })
	}
}
