// Sprache der Oberfläche: Deutsch oder Englisch.
// Die Texte stehen im Code auf Deutsch; t() schlägt die englische Fassung in EN nach.
// Platzhalter wie {name} werden in beiden Sprachen ersetzt.
import { EN } from './i18n-en.js'

// Node hat auch ein navigator-Objekt; nur ein echtes Fenster zählt als Browser.
const browser = typeof window === 'undefined' ? null : navigator
const stored = (() => {
	try { return browser ? localStorage.getItem('lang') : null } catch { return null }
})()

function pick() {
	if (stored === 'de' || stored === 'en') return stored
	// Im Server (Node) gibt es keinen Browser: dort ist alles für Agents und damit englisch.
	if (!browser) return 'en'
	for (const l of browser.languages?.length ? browser.languages : [browser.language || '']) {
		if (/^de\b/i.test(l)) return 'de'
		if (/^en\b/i.test(l)) return 'en'
	}
	return 'en'
}

export const lang = pick()
if (typeof document !== 'undefined') document.documentElement.lang = lang
export const langChoice = stored === 'de' || stored === 'en' ? stored : 'auto'
// Für Zahlen und Daten: im Englischen das Format des Browsers, wenn er englisch ist.
export const LOCALE = lang === 'de' ? 'de-DE' : (/^en\b/i.test(browser?.language || '') ? browser.language : 'en-US')

export function setLang(value) {
	try {
		if (value === 'de' || value === 'en') localStorage.setItem('lang', value)
		else localStorage.removeItem('lang')
	} catch {}
}

const fill = (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(vars[k]) : m) : text

export function t(text, vars) {
	if (lang === 'en') {
		const en = EN[text]
		if (en === undefined && browser && !t.missing.has(text)) {
			t.missing.add(text)
			console.debug('i18n: no English text for', JSON.stringify(text))
		}
		return fill(en ?? text, vars)
	}
	return fill(text, vars)
}
t.missing = new Set()

// Ein oder viele: plural(n, '1 Frage', '{n} Fragen').
export const plural = (n, one, many, vars) => t(n === 1 ? one : many, { n, ...vars })
