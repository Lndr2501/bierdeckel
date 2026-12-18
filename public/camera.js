// Kamera: {x, y, z} mit Bildschirm = x + Welt * z.
// Kleine Schritte gleiten nach, weite Wege fliegen in einem Bogen (van Wijk und Nuij, 2003).
export function createCamera({ world, viewport, calm, onMove, limit = v => v }) {
	let view = { x: 0, y: 0, z: 1 }
	let goal = null, flight = null, spin = null, frame = 0, last = 0, idle = 0

	function paint() {
		world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`
		world.classList.add('moving')
		clearTimeout(idle)
		// In Ruhe neu rastern, damit der Text scharf ist.
		idle = setTimeout(() => world.classList.remove('moving'), 160)
		onMove(view)
	}
	function stop() {
		goal = flight = spin = null
	}
	function run() {
		if (frame) return
		last = performance.now()
		frame = requestAnimationFrame(tick)
	}
	function tick(now) {
		frame = 0
		const dt = Math.min(48, Math.max(1, now - last))
		last = now
		if (flight) {
			const k = Math.min(1, (now - flight.start) / flight.time)
			view = flight.at(flight.slow ? (1 - Math.cos(Math.PI * k)) / 2 : k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)
			if (k === 1) view = flight.to, flight = null
		} else if (goal) {
			// Alle drei Werte mit demselben Faktor: So bleibt der Punkt unter dem Zeiger stehen.
			const a = 1 - Math.exp(-dt / 55)
			view = { x: view.x + (goal.x - view.x) * a, y: view.y + (goal.y - view.y) * a, z: view.z + (goal.z - view.z) * a }
			if (Math.abs(goal.x - view.x) + Math.abs(goal.y - view.y) < 0.3 && Math.abs(goal.z / view.z - 1) < 0.0005) view = goal, goal = null
		} else if (spin) {
			view = limit({ ...view, x: view.x + spin.x * dt, y: view.y + spin.y * dt })
			const f = Math.exp(-dt / 280)
			spin = { x: spin.x * f, y: spin.y * f }
			if (Math.hypot(spin.x, spin.y) < 0.02) spin = null
		}
		paint()
		if (flight || goal || spin) run()
	}

	return {
		get view() { return view },
		get target() { return flight?.to || goal || view },
		get busy() { return !!(flight || goal || spin) },
		stop,
		set(v) {
			stop()
			view = v
			paint()
		},
		panBy(dx, dy) {
			if (goal) goal = { ...goal, x: goal.x + dx, y: goal.y + dy }
			flight = spin = null
			view = limit({ ...view, x: view.x + dx, y: view.y + dy })
			paint()
		},
		glideBy(dx, dy) {
			const from = goal || view
			flight = spin = null
			goal = limit({ ...from, x: from.x + dx, y: from.y + dy })
			if (calm.matches) return this.set(goal)
			run()
		},
		zoomAt(factor, cx, cy, direct) {
			const from = goal || view
			const z = Math.min(4, Math.max(0.08, from.z * factor))
			const next = limit({ z, x: cx - (cx - from.x) * z / from.z, y: cy - (cy - from.y) * z / from.z })
			flight = spin = null
			if (direct || calm.matches) return this.set(next)
			goal = next
			run()
		},
		fling(vx, vy) {
			if (calm.matches || Math.hypot(vx, vy) < 0.15) return
			stop()
			const v = Math.min(1, 4 / Math.hypot(vx, vy))
			spin = { x: vx * v, y: vy * v }
			run()
		},
		// slow: {speed} für eine ruhige Fahrt wie im Film, {ms} für eine feste Dauer. Antwort: so lange dauert der Flug.
		flyTo(to, instant, slow) {
			stop()
			if (instant || calm.matches) return this.set(to), 0
			const W = viewport.clientWidth, H = viewport.clientHeight
			const from = view
			const a = [(W / 2 - from.x) / from.z, (H / 2 - from.y) / from.z, W / from.z]
			const b = [(W / 2 - to.x) / to.z, (H / 2 - to.y) / to.z, W / to.z]
			const { at, length } = arc(a, b)
			if (length < 0.001) return this.set(to), 0
			flight = {
				to, slow, start: performance.now(), time: !slow ? Math.min(1500, 420 + length * 420) : slow.ms || Math.min(3000, 1000 + length * 600) / slow.speed,
				at(k) {
					const [cx, cy, w] = at(k)
					const z = W / w
					return { z, x: W / 2 - cx * z, y: H / 2 - cy * z }
				},
			}
			run()
			return flight.time
		},
	}
}

function arc([ux0, uy0, w0], [ux1, uy1, w1]) {
	const rho = 1.25, rho2 = rho * rho
	const dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy
	if (d2 < 1e-6) {
		const S = Math.log(w1 / w0) / rho
		return { length: Math.abs(S), at: t => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)] }
	}
	const d1 = Math.sqrt(d2)
	const b0 = (w1 * w1 - w0 * w0 + rho2 * rho2 * d2) / (2 * w0 * rho2 * d1)
	const b1 = (w1 * w1 - w0 * w0 - rho2 * rho2 * d2) / (2 * w1 * rho2 * d1)
	const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
	const S = (r1 - r0) / rho
	return {
		length: Math.abs(S),
		at(t) {
			const s = t * S, c = Math.cosh(r0)
			const u = w0 / (rho2 * d1) * (c * Math.tanh(rho * s + r0) - Math.sinh(r0))
			return [ux0 + u * dx, uy0 + u * dy, w0 * c / Math.cosh(rho * s + r0)]
		},
	}
}
