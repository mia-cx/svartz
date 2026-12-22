/**
 * SvelteKit decodes every address and `id` in a page it prerenders, and stops the whole build at one it can't, such as
 * `/%E0%A4%A` or `id="50%"`, before any of its handlers is asked. So one page's typo would keep every page from being
 * published.
 */

/** A start tag, and in it the attributes SvelteKit's crawler reads. Quotes in text aren't in a tag, so prose stays. */
const START_TAG = /<[a-z](?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const CRAWLED = /(\s(href|src|srcset|id|name|content)=)("[^"]*"|'[^']*'|[^\s"'>]+)/gi;
/** Another site's address, which SvelteKit leaves alone. Old sites use some that decode to no text, such as `%E9`. */
const ELSEWHERE = /^["']?(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

const decodes = (text: string): boolean => {
	try {
		// The bundler drops a call whose result nothing uses, and with it the error.
		return decodeURI(text) !== undefined;
	} catch {
		return false;
	}
};

/** `text` with each `%` that starts no character written as `%25`, or every `%` when that isn't enough. */
function escapePercents(text: string): string {
	const stray = text.replace(/%(?![0-9a-f]{2})/gi, '%25');
	return decodes(stray) ? stray : text.replaceAll('%', '%25');
}

/** `html` with every address in it decodable. `report` gets each one that wasn't, as written. */
export function decodable(html: string, report: (address: string) => void): string {
	if (!html.includes('%')) return html;
	return html.replace(START_TAG, (tag) => {
		if (!tag.includes('%')) return tag;
		return tag.replace(CRAWLED, (attribute, start: string, name: string, value: string) => {
			const isId = /^(?:id|name)$/i.test(name);
			// SvelteKit doesn't read what follows a `?`, nor any `content` that isn't an address, such as "50% off".
			if (decodes(isId ? value : value.replace(/\?[^#]*/, ''))) return attribute;
			if (!isId && ELSEWHERE.test(value)) return attribute;
			if (/^content$/i.test(name) && !/^["']?\//.test(value)) return attribute;
			report(value.replace(/^(["'])(.*)\1$/s, '$2'));
			return start + escapePercents(value);
		});
	});
}
