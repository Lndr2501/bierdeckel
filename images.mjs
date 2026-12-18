// Bilder aus dem Netz holen und Maße auslesen.
// Der Dienst steht im Heimnetz und ist öffentlich: Adressen aus privaten Netzen sind deshalb tabu.
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import { BlockList, isIP } from 'node:net'

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
const LIMIT = 12 * 1024 * 1024

const blocked = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(net, bits)
export const isPublic = ip => isIP(ip) === 4 && !blocked.check(ip)

// Geprüft wird die Adresse, mit der wirklich verbunden wird. So hilft auch ein umgebogener DNS-Eintrag nicht.
function lookup(host, options, done) {
	dns.lookup(host, { family: 4, all: true }, (err, list) => {
		if (err) return done(err)
		const good = list.filter(a => isPublic(a.address))
		if (!good.length || good.length !== list.length) return done(Object.assign(new Error('Adresse im privaten Netz'), { code: 'EPRIVATE' }))
		options.all ? done(null, good) : done(null, good[0].address, 4)
	})
}

export function fetchImage(address, hops = 0) {
	return new Promise((resolve, reject) => {
		// Meldungen englisch mit {platzhaltern}; der Server übersetzt sie beim Senden (messages-de.mjs).
		const no = (text, vars) => reject(Object.assign(new Error(vars ? text.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m) : text), { status: 400, template: text, vars }))
		let url
		try {
			url = new URL(address)
		} catch {
			return no('"url" is not a valid address')
		}
		if (!/^https?:$/.test(url.protocol) || url.port || url.username) return no('"url" must be a plain http or https address without a port')
		const host = url.hostname.replace(/^\[|\]$/g, '')
		if (isIP(host) && !isPublic(host)) return no('Images from private networks are not allowed')
		const req = (url.protocol === 'https:' ? https : http).get(url, { lookup, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Bierdeckel/2.0)', Accept: 'image/webp,image/png,image/jpeg,image/gif' } }, res => {
			if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
				res.resume()
				if (hops >= 4) return no('The image redirects too often')
				let next
				try {
					next = new URL(res.headers.location, url).href
				} catch {
					return no('The image redirects to an invalid address')
				}
				return fetchImage(next, hops + 1).then(resolve, reject)
			}
			if (res.statusCode !== 200) {
				res.resume()
				return no('The image address answers with {status}. Use the direct address of the image file or upload it via /images.', { status: res.statusCode })
			}
			const chunks = []
			let size = 0
			res.on('data', c => {
				size += c.length
				if (size > LIMIT) {
					req.destroy()
					return no('The image is larger than 12 MB')
				}
				chunks.push(c)
			})
			res.on('end', () => {
				const data = Buffer.concat(chunks)
				const type = sniff(data)
				type ? resolve({ data, type }) : no('There is no PNG, JPEG, WebP or GIF at that address. Use the direct address of the image file, not of the web page.')
			})
			res.on('error', () => no('The image could not be loaded'))
		})
		req.setTimeout(15000, () => req.destroy(new Error('timeout')))
		req.on('error', e => e.code === 'EPRIVATE' ? no('Images from private networks are not allowed') : no('The image could not be loaded ({error})', { error: e.code || e.message }))
	})
}

export function sniff(b) {
	if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return 'image/png'
	if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
	if (b.length > 10 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
	if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
	return null
}

// Maße, damit die Karte schon vor dem Laden die richtige Höhe hat. null, wenn unklar.
export function measure(b, type) {
	try {
		if (type === 'image/png') return [b.readUInt32BE(16), b.readUInt32BE(20)]
		if (type === 'image/gif') return [b.readUInt16LE(6), b.readUInt16LE(8)]
		if (type === 'image/webp') {
			const kind = b.toString('latin1', 12, 16)
			if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)]
			if (kind === 'VP8L') {
				const n = b.readUInt32LE(21)
				return [1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff)]
			}
			return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
		}
		let turned = false
		for (let i = 2; i + 9 < b.length;) {
			if (b[i] !== 0xff) return null
			const mark = b[i + 1], len = b.readUInt16BE(i + 2)
			if (mark === 0xe1 && b.toString('latin1', i + 4, i + 8) === 'Exif') turned = sideways(b.subarray(i + 10, i + 2 + len))
			if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
				const size = [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]
				return turned ? size.reverse() : size
			}
			i += 2 + len
		}
	} catch {}
	return null
}

function sideways(t) {
	const le = t.toString('latin1', 0, 2) === 'II'
	const u16 = o => le ? t.readUInt16LE(o) : t.readUInt16BE(o)
	const at = le ? t.readUInt32LE(4) : t.readUInt32BE(4)
	for (let i = 0, n = u16(at); i < n; i++) if (u16(at + 2 + i * 12) === 0x112) return u16(at + 10 + i * 12) >= 5
	return false
}

export { TYPES as IMAGE_TYPES }
