// Eingeschränkte Zugänge: Jede Person bekommt einen eigenen Link mit Namen, Rechten und Ablauf.
// Was hier nicht ausdrücklich erlaubt ist, ist verboten.
export const ROLES = ['view', 'talk', 'work']

const TALK = [/^POST (say|think|done)$/, /^POST cards\/:id\/(comments|vote)$/]
const WORK = [...TALK, /^POST (cards|images|sections|links|restore)$/]
// Nur an Eigenem. Wem etwas gehört, steht als "share" am Eintrag, nicht am Namen.
const OWN = /^(PATCH|DELETE) (cards|sections|links)\/:id$/

// Antwort: '' heißt erlaubt, sonst der Grund. item(type, id) holt den Eintrag, others(sectionId) zählt Fremdes darin.
export function refuse(who, owner, method, [what = '', id, sub], { item, others }) {
	if (!who.role || method === 'GET') return ''
	const call = `${method} ${what}${id ? '/:id' : ''}${sub ? `/${sub}` : ''}`
	if (who.role === 'view') return `Mit diesem Link kannst du nur zuschauen. Mehr Rechte gibt dir ${owner}.`
	if ((who.role === 'work' ? WORK : TALK).some(r => r.test(call))) return ''
	if (who.role === 'work' && OWN.test(call)) {
		if (item(what.slice(0, -1), id).share !== who.share) return `Das gehört nicht dir. Mit diesem Link änderst und löschst du nur Eigenes. Schreib ${owner} einen Kommentar dazu.`
		if (call === 'DELETE sections/:id' && others(id)) return 'In diesem Bereich liegen Karten von anderen. Löschen geht erst, wenn nur noch deine darin sind.'
		return ''
	}
	return who.role === 'talk' ? `Mit diesem Link kannst du kommentieren und abstimmen, aber nichts anlegen oder ändern. Mehr Rechte gibt dir ${owner}.` : `Das darf nur ${owner}.`
}
