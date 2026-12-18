// Eingeschränkte Zugänge: Jede Person bekommt einen eigenen Link mit Namen, Rechten und Ablauf.
// Was hier nicht ausdrücklich erlaubt ist, ist verboten.
export const ROLES = ['view', 'talk', 'work']

const TALK = [/^POST (say|status|think|done)$/, /^POST cards\/:id\/(comments|vote)$/]
const WORK = [...TALK, /^POST (cards|images|sections|links|restore)$/]
// Nur an Eigenem. Wem etwas gehört, steht als "share" am Eintrag, nicht am Namen.
const OWN = /^(PATCH|DELETE) (cards|sections|links)\/:id$/

// Antwort: '' heißt erlaubt, sonst der Grund als [Meldung, Platzhalter] (englisch, übersetzt wird beim Senden). item(type, id) holt den Eintrag, others(sectionId) zählt Fremdes darin.
export function refuse(who, owner, method, [what = '', id, sub], { item, others }) {
	if (!who.role || method === 'GET') return ''
	const call = `${method} ${what}${id ? '/:id' : ''}${sub ? `/${sub}` : ''}`
	if (who.role === 'view') return ['With this link you can only watch. {owner} can give you more rights.', { owner }]
	if ((who.role === 'work' ? WORK : TALK).some(r => r.test(call))) return ''
	if (who.role === 'work' && OWN.test(call)) {
		if (item(what.slice(0, -1), id).share !== who.share) return ['That is not yours. With this link you only change and delete your own things. Leave {owner} a comment about it.', { owner }]
		if (call === 'DELETE sections/:id' && others(id)) return ['This section holds cards by others. You can delete it once only yours are left.']
		return ''
	}
	return who.role === 'talk' ? ['With this link you can comment and vote, but not create or change anything. {owner} can give you more rights.', { owner }] : ['Only {owner} may do that.', { owner }]
}
