import { api, toast } from './util.js'
import { t } from './i18n.js'

// Regie für Film und Mitlaufen: immer eine Szene nach der anderen.
// Weiter geht es erst, wenn die Kamera da ist, die Stimme ausgeredet hat und genug Zeit zum Lesen war.

const get = (k, or) => localStorage.getItem(`film.${k}`) ?? or
export const SPEED = { min: 0.5, max: 3, step: 0.1 }
// Kürzester gültiger Ton: Einmal bei einem Klick abgespielt, darf die Seite später selbst sprechen.
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='
const SCREEN = 84 // Zeichen, die gleichzeitig als Untertitel stehen

// host: show(Szene) fliegt hin und nennt die Dauer, settle(Szene, ms) läuft während der Szene,
// reading(Szene) sagt, wie viele Sekunden man zum Lesen braucht, busy() ist wahr, solange die Person selbst etwas tut.
export function createFilm({ url, host, captionEl }) {
	const audio = new Audio()
	const loaded = new Map()
	let voices = [], list = [], at = -1, mode = null, run = 0, looping = false
	let paused = false, skip = false, talk = null, lock = null, warned = false, unlocked = false

	const soundOn = () => voices.length > 0 && get('sound', '1') === '1'
	const speed = () => Math.min(SPEED.max, Math.max(SPEED.min, Number(get('speed', 1)) || 1))
	const voice = () => voices.some(v => v.id === get('voice')) ? get('voice') : voices[0]?.id
	// Der erste Agent bekommt die gewählte Stimme, jeder weitere die nächste aus der Liste.
	const voiceFor = i => voices[(voices.findIndex(v => v.id === voice()) + Math.max(0, i)) % voices.length]?.id

	// ---------------------------------------------------------------- Stimme

	function unlock() {
		if (unlocked || !soundOn() || (talk && !talk.silent)) return
		audio.src = SILENCE
		audio.play().then(() => { unlocked = true }, () => {})
	}
	function load(x) {
		if (!x?.ask || !soundOn() || !host.voiced()) return Promise.resolve(null)
		const query = new URLSearchParams({ ...x.ask, voice: voiceFor(x.speaker) }), key = `${query}|${x.rev}`
		if (!loaded.has(key)) {
			loaded.set(key, api(url(`/voice?${query}`)).then(r => r.audio ? { text: r.text, seconds: r.seconds, src: URL.createObjectURL(new Blob([Uint8Array.from(atob(r.audio), c => c.charCodeAt(0))], { type: 'audio/mpeg' })) } : null).catch(e => {
				loaded.delete(key)
				if (!warned) toast(e.message)
				warned = true
				return null
			}))
			if (loaded.size > 60) {
				const [old, p] = loaded.entries().next().value
				loaded.delete(old)
				p.then(s => s && URL.revokeObjectURL(s.src))
			}
		}
		return loaded.get(key)
	}
	async function say(s) {
		// silent: Der Ton geht nicht (gesperrt oder kein Lautsprecher). Dann laufen die Untertitel nach der Uhr.
		const mine = talk = { ...s, lines: lines(s.text), live: true, at: 0, silent: false }
		audio.src = s.src
		talk.chars = talk.lines.reduce((n, l) => n + l.length, 0)
		try { await audio.play() } catch (e) {
			if (e.name === 'NotAllowedError') toast(t('Dein Browser sperrt den Ton. Klick einmal aufs Bild, dann spreche ich weiter.'))
			mine.silent = true
		}
	}
	audio.addEventListener('ended', () => { if (talk) talk.live = false })
	audio.addEventListener('error', () => { if (talk) talk.silent = true })
	function hush() {
		talk = null
		audio.pause()
		captionEl.textContent = ''
	}
	function lines(text) {
		const out = []
		for (const sentence of text.match(/.+?(?<!\b(?:Kl|ca|Nr|[A-Za-z]|\d{1,2})\.)(?<=[.!?…]["“”)]*)(?=\s+["„(]?[A-ZÄÖÜ\d]|$)|.+$/g) || []) {
			// Gleich lange Zeilen, damit kein einzelnes Wort übrig bleibt.
			const all = sentence.trim(), want = all.length / Math.ceil(all.length / SCREEN)
			let line = ''
			for (const w of all.split(/\s+/)) {
				if (line && line.length + w.length / 2 >= want) { out.push(line); line = '' }
				line += `${line && ' '}${w}`
			}
			if (line) out.push(line)
		}
		return out
	}
	function subtitle() {
		let left = (talk.silent ? talk.at : audio.currentTime) / talk.seconds * talk.chars, i = 0
		while (i < talk.lines.length - 1 && left >= talk.lines[i].length) left -= talk.lines[i++].length
		if (captionEl.textContent !== talk.lines[i]) captionEl.textContent = talk.lines[i] || ''
	}

	// ---------------------------------------------------------------- Ablauf

	const still = () => paused || host.busy()
	const tick = () => new Promise(r => setTimeout(r, 60))
	// Wartet, bis done() stimmt oder die Zeit um ist. Pause hält die Uhr und die Stimme an.
	// rate: Beim Lesen läuft die Uhr so schnell, wie der Regler steht, auch wenn er mittendrin bewegt wird.
	async function hold(id, ms, done = () => false, rate = () => 1) {
		let left = ms, last = performance.now()
		while (run === id && !skip && left > 0 && !done()) {
			await tick()
			const now = performance.now()
			if (still()) { if (talk && !audio.paused) audio.pause() } else {
				left -= (now - last) * rate()
				if (talk) talk.at += (now - last) / 1000
				if (talk?.silent && talk.at > talk.seconds) talk.live = false
				if (talk?.live && !talk.silent && audio.paused && !audio.ended) audio.play().catch(() => {})
			}
			if (talk) subtitle()
			last = now
		}
		return run === id && !skip
	}
	async function loop() {
		if (looping) return
		looping = true
		const id = run
		while (run === id && at + 1 < list.length) {
			const x = list[++at]
			skip = false
			if (!host.exists(x)) continue
			let sound
			load(x).then(s => { sound = s })
			for (const next of list.slice(at + 1, at + 3)) load(next)
			const fly = host.show(x) || 0
			host.changed()
			const read = host.reading(x) * 1000 * (mode === 'live' && !host.voiced() ? 0.7 : 1)
			if (!await hold(id, fly * 0.75)) { hush(); continue }
			if (!await hold(id, 12000, () => sound !== undefined)) { hush(); if (skip || run !== id) continue }
			host.settle(x, sound ? Math.max(sound.seconds * 1000, 4000) : read / speed())
			if (sound) {
				const t0 = performance.now()
				await say(sound)
				await hold(id, sound.seconds * 1000 + 4000, () => !talk?.live)
				const spoken = performance.now() - t0
				if (run === id && !skip) captionEl.textContent = ''
				talk = null
				await hold(id, Math.max(1300, Math.min(read * 0.6, 9000) - spoken), undefined, speed)
			} else await hold(id, read, undefined, speed)
			if (run === id) hush()
		}
		looping = false
		if (run !== id) return list.length && mode ? loop() : undefined
		if (mode === 'film') stop(true)
		else host.changed()
	}
	const awake = on => {
		if (!on) { lock?.then?.(l => l?.release()).catch(() => {}); lock = null }
		else if (!lock) lock = navigator.wakeLock?.request('screen').catch(() => null)
	}
	function play(scenes, from = 0) {
		run++
		hush()
		mode = 'film'
		paused = warned = false
		list = scenes
		at = from - 1
		skip = true
		unlock()
		awake(true)
		host.changed()
		loop()
	}
	// Live: hinten anstellen. Gedanken kommen nur dran, wenn gerade nichts anderes wartet, sonst hinkt der Film hinterher.
	function add(x) {
		const rest = list.slice(at + 1)
		if (mode === 'film') {
			if (x.kind === 'card' && !list.some(y => y.id === x.id)) list.splice(list.at(-1)?.kind === 'end' ? -1 : list.length, 0, x)
			return
		}
		if (x.kind === 'thought' && looping && rest.some(y => y.kind === 'card')) return
		if (looping && rest.some(y => y.id === x.id && y.kind === x.kind)) return Object.assign(rest.find(y => y.id === x.id && y.kind === x.kind), x)
		if (!looping) { list = []; at = -1; run++; paused = warned = false }
		mode = 'live'
		list = list.filter((y, i) => i <= at || y.kind !== 'thought')
		list.push(x)
		host.changed()
		loop()
	}
	function stop(ended = false) {
		if (!mode) return
		const was = mode
		run++
		mode = null
		list = []
		at = -1
		paused = false
		hush()
		awake(false)
		host.stopped(was, ended)
	}

	return {
		play, add, stop, unlock, speed, soundOn, voice,
		set voices(v) { voices = v || [] },
		get voices() { return voices },
		get mode() { return mode },
		get active() { return !!mode && (mode === 'film' || looping) },
		get paused() { return paused },
		get now() { return looping ? list[at] : null },
		get place() { return { at, total: list.length } },
		toggle() { paused = !paused; unlock(); host.changed() },
		go(d) {
			if (d < 0) at = Math.max(-1, at - 2)
			paused = false
			skip = true
		},
		set(k, v) {
			localStorage.setItem(`film.${k}`, v)
			if (k !== 'speed') loaded.clear()
			if (k === 'sound' && v === '0') { if (talk) talk.live = false; audio.pause(); captionEl.textContent = '' }
			else if (k === 'sound') unlock()
			host.changed()
		},
		async sample(id) {
			const r = await api(url(`/voice?sample=1&voice=${id}`))
			audio.src = `data:audio/mpeg;base64,${r.audio}`
			await audio.play()
		},
	}
}
