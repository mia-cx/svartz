/**
 * SvelteKit decodes every address and `id` in a page it prerenders, and stops the whole build at one it can't, such as
 * `/%E0%A4%A` or `id="50%"`, before any of its handlers is asked. So one page's typo would keep every page from being
 * published.
 *
 * This follows `crawl.js` and `prerender.js` in `src/core/postbuild` of SvelteKit 3.3.1, and
 * `tests/decodable.test.ts` runs its results through that crawler:
 *
 * - It reads every start tag, wherever it stands: also in a `<textarea>`, or where a browser drops it, but not in a
 *   comment, a CDATA section, a `<script>` or a `<style>`. Hence the tags on their way into parse5's parser, and not its
 *   tree, which has only what is left. The parser knows where a browser takes a tag for text.
 * - It resolves `href` (unless `rel` says `external`), `src`, each candidate of a `srcset`, and the `content` of a few
 *   `<meta>` tags against the page and its `<base>`. An address it can't resolve goes to `handleInvalidUrl`.
 * - An address on this site it reads again as one of a host, where `/\` starts another host's name and may throw. It
 *   decodes the path, and the path with the fragment. It never decodes a query, nor
 *   anything of another site's address.
 * - It decodes every `id`, and the `name` of an `<a>`.
 * - Of two attributes with one name it takes the last, and a browser the first.
 * - After a `<` that opens nothing it skips a character, and so misses the start of a tag or comment right behind it.
 *
 * What a browser shows stays the same.
 */
import { Parser, TokenizerMode } from 'parse5';

/** @typedef {import('parse5').Token.TagToken} TagToken */

/** Without a `%` or a backslash, spelled out or not, the crawler gets through any page. */
const MAY_STOP = /%|\\|&#|&percnt;|&bsol;/i;
/** `CRAWLABLE_META_NAME_ATTRS` in `crawl.js`. */
const META = new Set([
	...['og:url', 'og:image', 'og:image:url', 'og:image:secure_url', 'og:video', 'og:video:url', 'og:video:secure_url'],
	...['og:audio', 'og:audio:url', 'og:audio:secure_url', 'twitter:image']
]);
const INTERNAL = new URL('a://');
/** Text of an SVG or a formula that holds no tag, whatever it looks like. */
const CDATA = /<!\[CDATA\[[^]*?(?:\]\]>|$)/g;
/** A reference such as `&#37` without its `;`, which a browser decodes and the crawler doesn't. */
const UNFINISHED = /&#(?:\d+(?![\d;])|x[\da-f]+(?![\da-f;]))/i;
/** An attribute with its value, from where it starts. parse5 gives a wrong end when something follows its quote directly. */
const ATTRIBUTE = /=?[^\s=/>]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/y;

/** @param {string} text */
function decodes(text) {
	try {
		// The bundler drops a call whose result nothing uses, and with it the error.
		return decodeURI(text) !== undefined;
	} catch {
		return false;
	}
}

/**
 * `text` with each `%` that starts no character written as `%25`, or every `%` when that isn't enough.
 * @param {string} text
 */
function escapePercents(text) {
	if (decodes(text)) return text;
	const stray = text.replace(/%(?![0-9a-f]{2})/gi, '%25');
	return decodes(stray) ? stray : text.replaceAll('%', '%25');
}

/**
 * `resolve` in SvelteKit's `utils/url.js`: a path on this site, or another site's whole address.
 * @param {string} base
 * @param {string} address
 */
function resolve(base, address) {
	if (address.startsWith('//')) return address;
	const url = new URL(address, new URL(base, INTERNAL));
	return url.protocol === INTERNAL.protocol ? url.pathname + url.search + url.hash : url.href;
}

/**
 * Whether the crawler gets through `address`, on a page at `base`.
 * @param {string} base
 * @param {string} address
 */
function readable(base, address) {
	let resolved;
	try {
		resolved = resolve(base, address);
	} catch {
		return true;
	}
	if (!resolved.startsWith('/') || resolved.startsWith('//')) return true;
	try {
		const { pathname, hash } = new URL(resolved, 'http://localhost');
		return decodes(pathname) && decodes(pathname + hash);
	} catch {
		return false;
	}
}

/**
 * `address` with its path and its fragment decodable. Its query stays, since the crawler never reads it.
 * @param {string} address
 */
function escapeAddress(address) {
	const [, path = '', query = '', fragment = ''] = /^([^?#]*)(\?[^#]*)?(#[^]*)?$/.exec(address) ?? [];
	return escapePercents(path) + query + escapePercents(fragment);
}

/**
 * A `<base>`'s address. The crawler takes every link on the page for one on this site unless it names a scheme, so its
 * own percents have to decode as well, and a backslash may not start another host's name.
 * @param {string} address
 */
const repairBase = (address) => (/^[a-z][a-z\d+\-.]*:/i.test(address) ? address : escapeAddress(address).replaceAll('\\', '%5C'));

/**
 * @param {string} base
 * @param {string} address
 */
function repairAddress(base, address) {
	if (readable(base, address)) return address;
	const repaired = escapeAddress(address);
	const withoutBackslash = repaired.replaceAll('\\', '%5C');
	// A URL drops line breaks, which can join a `%` to what follows it.
	const plain = address.replaceAll('%', '%25').replaceAll('\\', '%5C');
	return [repaired, withoutBackslash].find((attempt) => readable(base, attempt)) ?? plain;
}

/**
 * A `srcset`'s candidates as `crawl.js` splits them: at a comma after a descriptor, or one a space follows.
 * @param {string} srcset
 */
function candidatesOf(srcset) {
	/** @type {string[]} */
	const candidates = [];
	let rest = srcset.trim();
	let insideUrl = true;
	for (let i = 0; i < rest.length; i++) {
		if (rest[i] === ',' && (!insideUrl || /[\s\n\r]/.test(rest[i + 1] ?? ''))) {
			candidates.push(rest.slice(0, i));
			rest = rest.slice(i + 1).trim();
			i = 0;
			insideUrl = true;
		} else if (/[\s\n\r]/.test(rest[i] ?? '')) {
			insideUrl = false;
		}
	}
	return [...candidates, rest];
}

/**
 * @param {string} name
 * @param {string} value
 */
const written = (name, value) => `${name}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`;

/**
 * `tag` written anew with `attrs`, and without anything that looks like a tag in it.
 * @param {TagToken} tag
 * @param {readonly { name: string, value: string }[]} attrs
 */
const wholeTag = (tag, attrs) =>
	`<${[tag.tagName, ...attrs.map(({ name, value }) => written(name, value).replaceAll('</', '&lt;/'))].join(' ')}${tag.selfClosing ? ' /' : ''}>`;

/**
 * `html`, the page at `path`, with every address in it that SvelteKit's crawler would stop at repaired, and nothing else
 * changed. `report` gets each of them as the page has it.
 * @param {string} html
 * @param {string} path
 * @param {(address: string) => void} report
 * @returns {string}
 */
export function decodable(html, path, report) {
	if (!MAY_STOP.test(html)) return html;
	const original = html;
	// As a browser reads it. parse5's positions are off behind a line break of two characters.
	html = html.replace(/\r\n?/g, '\n');
	/** @type {{ start: number, end: number, text: string }[]} */
	const edits = [];
	let base = path;
	let repeats = false;
	/** Where the last tag or comment ended. Text follows, and at the end of the page maybe a tag nobody closed. */
	let end = 0;
	/**
	 * What that text is to a browser: `code` is a script's or a style's, which the crawler skips. It looks for tags in the
	 * other two: `text`, a `<textarea>`'s or a `<title>`'s, and `raw`, such as an `<iframe>`'s, where `&lt;` is no `<`.
	 * @type {'code' | 'text' | 'raw' | undefined}
	 */
	let inside;

	/**
	 * A tag's name as the crawler takes it: `a` for `<a-b>` too.
	 * @param {TagToken} tag
	 */
	const nameOf = (tag) => /^[a-z0-9]*/i.exec(tag.tagName)?.[0];
	/**
	 * The value of `tag`'s attribute `name` as the crawler can read it.
	 * @param {TagToken} tag
	 * @param {string} name
	 * @param {string} value
	 */
	function repair(tag, name, value) {
		/** @param {string} wanted */
		const attribute = (wanted) => tag.attrs.find((candidate) => candidate.name === wanted)?.value;
		/** @param {string} one */
		const address = (one) => {
			const repaired = repairAddress(base, one);
			if (repaired !== one) report(one);
			return repaired;
		};
		switch (name) {
			case 'name':
				if (nameOf(tag) !== 'a') return value;
			// falls through
			case 'id': {
				const repaired = escapePercents(value);
				if (repaired !== value) report(value);
				return repaired;
			}
			case 'href':
				if (nameOf(tag) !== 'base') return /\bexternal\b/i.test(attribute('rel') ?? '') ? value : address(value);
				if (repairBase(value) !== value) report(value);
				return repairBase(value);
			case 'src':
				return address(value);
			case 'srcset': {
				const candidates = candidatesOf(value);
				const repaired = candidates.map((candidate) => candidate.replace(/^\S+/, address));
				return repaired.some((candidate, index) => candidate !== candidates[index]) ? repaired.join(', ') : value;
			}
			case 'content':
				return nameOf(tag) === 'meta' && META.has(attribute('name') ?? attribute('property') ?? '') ? address(value) : value;
			default:
				return value;
		}
	}

	/**
	 * Repair what a browser drops, such as `<!x <a href="…">`, where the crawler still looks for tags.
	 * @param {number} start
	 * @param {number} until
	 */
	function repairUnseen(start, until) {
		const source = html.slice(start, until);
		const repaired = source
			.replace(/%|&#0*37;?|&#x0*25;?|(?:&|&#0*38;?|&#x0*26;?|&amp;)percnt;/gi, '%25')
			.replace(/\\|&#0*92;?|&#x0*5c;?|(?:&|&#0*38;?|&#x0*26;?|&amp;)bsol;/gi, '%5C');
		if (repaired === source) return;
		report(source.slice(0, 80));
		edits.push({ start, end: until, text: repaired });
	}

	/**
	 * The text from `end` up to `until`. Of CDATA only the first `<` stays, and its length.
	 * @param {number} until
	 */
	const textUpTo = (until) => {
		const text = html.slice(end, until);
		return parser.tokenizer.inForeignNode ? text.replace(CDATA, (section) => '<'.padEnd(section.length)) : text;
	};
	/**
	 * Go past the text up to the tag or comment at `location`, and past that.
	 * @param {{ startOffset: number, endOffset: number }} location
	 */
	function pass({ startOffset, endOffset }) {
		const text = textUpTo(startOffset);
		if (inside === 'raw') {
			const repaired = decodable(text, base, report);
			if (repaired !== text) edits.push({ start: end, end: startOffset, text: repaired });
		} else if (inside === 'text') {
			if (decodable(text, base, () => {}) !== text) edits.push({ start: end, end: startOffset, text: text.replaceAll('<', '&lt;') });
		} else if (!inside) {
			for (const { index } of text.matchAll(/<(?=<|$)/g)) edits.push({ start: end + index, end: end + index + 1, text: '&lt;' });
		}
		inside = undefined;
		end = endOffset;
	}

	/**
	 * @param {TagToken} tag
	 * @param {import('parse5').Token.LocationWithAttributes} location
	 */
	function repairTag(tag, { startOffset, endOffset, attrs = {} }) {
		const repeated = repeats;
		repeats = false;
		if (nameOf(tag) === 'base') {
			const href = tag.attrs.find(({ name }) => name === 'href')?.value;
			try {
				// The rest of the tag already goes by it.
				if (href) base = resolve(base, repairBase(href));
			} catch {
				// The crawler keeps the base it had.
			}
		}
		// The crawler decodes `&#38;percnt;` twice.
		const repaired = tag.attrs.map(({ name, value }) => {
			const crawled = value.replaceAll('&percnt;', '%').replaceAll('&bsol;', '\\');
			const text = repair(tag, name, crawled);
			return { name, value, text: text === crawled ? value : text };
		});
		if (repeated && (nameOf(tag) === 'base' || MAY_STOP.test(html.slice(startOffset, endOffset)))) {
			// Without the later ones, which no browser reads, both see the same.
			edits.push({ start: startOffset, end: endOffset, text: wholeTag(tag, repaired.map(({ name, text }) => ({ name, value: text }))) });
		} else {
			for (const { name, value, text } of repaired) {
				const start = (ATTRIBUTE.lastIndex = attrs[name]?.startOffset ?? startOffset);
				const [source = ''] = ATTRIBUTE.exec(html) ?? [];
				if (text === value && !UNFINISHED.test(source)) continue;
				edits.push({ start, end: start + source.length, text: written(name, text) });
			}
		}
	}

	/** parse5's parser, which hands each tag on after its place and attributes were looked at here. */
	class Reader extends Parser {
		/** @param {TagToken} tag */
		onStartTag(tag) {
			if (tag.location) {
				pass(tag.location);
				if (['script', 'style'].includes(nameOf(tag) ?? '')) {
					// The crawler reads neither's attributes, but takes an end tag in between for the end, as in `<script id="a"</script>`.
					repeats = false;
					const { startOffset } = tag.location;
					if (/<\/s/i.test(html.slice(startOffset, end))) edits.push({ start: startOffset, end, text: wholeTag(tag, tag.attrs) });
				} else {
					repairTag(tag, tag.location);
				}
			}
			const { tagName } = tag;
			super.onStartTag(tag);
			const { state } = this.tokenizer;
			if (state === TokenizerMode.RCDATA) inside = 'text';
			else if (state !== TokenizerMode.DATA) inside = tagName === 'script' || tagName === 'style' ? 'code' : 'raw';
			// The crawler leaves a script at its first end tag, also where a comment in it holds that.
			if (inside === 'code') this.tokenizer.state = TokenizerMode.RAWTEXT;
		}
		/** @param {TagToken} tag */
		onEndTag(tag) {
			repeats = false;
			if (tag.location) {
				pass(tag.location);
				if (tag.attrs.length > 0) repairUnseen(tag.location.startOffset, end);
			}
			super.onEndTag(tag);
		}
		/** @param {import('parse5').Token.CommentToken} comment */
		onComment(comment) {
			if (comment.location) {
				const { startOffset } = comment.location;
				pass(comment.location);
				const source = html.slice(startOffset, end);
				if (source.startsWith('<![CDATA[')) {
					// Outside an SVG that is a comment up to the first `>`, but the crawler goes on to `]]>`. So make it one to both.
					if (!source.endsWith(']]>')) edits.push({ start: startOffset, end, text: `<!--${source.slice(2, -1)}-->` });
				} else if (!source.startsWith('<!--')) {
					repairUnseen(startOffset, end);
				}
			}
			super.onComment(comment);
		}
		/** @param {import('parse5').Token.DoctypeToken} doctype */
		onDoctype(doctype) {
			if (doctype.location) pass(doctype.location);
			super.onDoctype(doctype);
		}
		/** @param {import('parse5').Token.EOFToken} eof */
		onEof(eof) {
			const unclosed = inside ? -1 : textUpTo(html.length).search(/<[a-z/]/i);
			const from = unclosed < 0 ? html.length : end + unclosed;
			pass({ startOffset: from, endOffset: html.length });
			if (unclosed >= 0) repairUnseen(from, html.length);
			super.onEof(eof);
		}
	}
	const parser = new Reader({
		scriptingEnabled: false,
		onParseError({ code }) {
			if (code === 'duplicate-attribute') repeats = true;
		}
	});
	parser.tokenizer.write(html, true);
	if (edits.length === 0) return original;

	let position = 0;
	let result = '';
	for (const { start, end: until, text } of edits) {
		result += html.slice(position, start) + text;
		position = until;
	}
	return result + html.slice(position);
}
