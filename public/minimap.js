// Kleine Karte unten links: zeigt das ganze Brett und den sichtbaren Ausschnitt, Ziehen bewegt die Ansicht.
import { h, cssColor, onTheme } from './util.js'

const W = 176, H = 116, PAD = 10

export function createMinimap({ camera, viewport, rects, kindOf, colorOf }) {
	const canvas = h('canvas.minimap', { width: W * 2, height: H * 2, 'aria-hidden': 'true' })
	const g = canvas.getContext('2d')
	const cache = new Map()
	const css = name => cache.get(name) || cache.set(name, cssColor(name)).get(name)
	// Die Karten liegen fertig gemalt auf einem zweiten Bild. Beim Bewegen kommt nur der Rahmen neu darüber.
	const base = document.createElement('canvas')
	base.width = W * 2
	base.height = H * 2
	const bg = base.getContext('2d')
	let stale = true, size = { w: 1, h: 1 }
	new ResizeObserver(() => { size = { w: viewport.clientWidth, h: viewport.clientHeight }; draw() }).observe(viewport)
	onTheme(() => { cache.clear(); stale = true; draw() })
	let map = null, queued = 0

	function measure() {
		if (!rects.size) return map = null
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
		for (const r of rects.values()) {
			x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h)
		}
		const k = Math.min((W - PAD * 2) / (x1 - x0), (H - PAD * 2) / (y1 - y0))
		map = { k, x: (W - (x1 - x0) * k) / 2 - x0 * k, y: (H - (y1 - y0) * k) / 2 - y0 * k }
	}
	function box(g, x, y, w, hh, r) {
		g.beginPath()
		g.roundRect(x, y, Math.max(w, 1), Math.max(hh, 1), r)
	}
	function paintCards() {
		stale = false
		const g = bg
		g.setTransform(2, 0, 0, 2, 0, 0)
		g.clearRect(0, 0, W, H)
		for (const type of ['section', 'card']) for (const [id, r] of rects) {
			if (kindOf(id) !== type) continue
			g.fillStyle = css(type === 'section' ? '--raised' : colorOf(id))
			box(g, r.x * map.k + map.x, r.y * map.k + map.y, r.w * map.k, r.h * map.k, type === 'section' ? 3 : 1.5)
			g.fill()
		}
	}
	function paint() {
		queued = 0
		if (!map) return
		if (stale) paintCards()
		g.setTransform(1, 0, 0, 1, 0, 0)
		g.clearRect(0, 0, W * 2, H * 2)
		g.drawImage(base, 0, 0)
		g.setTransform(2, 0, 0, 2, 0, 0)
		const v = camera.view
		const l = Math.max(1, -v.x / v.z * map.k + map.x), t = Math.max(1, -v.y / v.z * map.k + map.y)
		const r = Math.min(W - 1, (size.w - v.x) / v.z * map.k + map.x), b = Math.min(H - 1, (size.h - v.y) / v.z * map.k + map.y)
		// Ist alles zu sehen, braucht es keinen Rahmen.
		if (r <= l || b <= t || (l === 1 && t === 1 && r === W - 1 && b === H - 1)) return
		g.lineWidth = 1.5
		g.strokeStyle = css('--ink')
		box(g, l, t, r - l, b - t, 5)
		g.stroke()
	}
	const draw = () => { queued ||= requestAnimationFrame(paint) }
	const go = e => {
		if (!map) return
		const b = canvas.getBoundingClientRect(), z = camera.target.z
		const x = (e.clientX - b.left - map.x) / map.k, y = (e.clientY - b.top - map.y) / map.k
		const t = camera.target
		camera.glideBy(viewport.clientWidth / 2 - x * z - t.x, viewport.clientHeight / 2 - y * z - t.y)
	}
	canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); go(e) })
	canvas.addEventListener('pointermove', e => { if (canvas.hasPointerCapture(e.pointerId)) go(e) })
	return { el: canvas, draw, update() { measure(); stale = true; draw() } }
}
