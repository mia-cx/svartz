import { describe, expect, it } from 'vitest';
import { builtInNotices, noticeText, pageNotices, readNotices } from './notices.js';

const read = (...pages: [path: string, title: string, properties: Record<string, unknown>][]) => {
	const { notices, problems } = readNotices(pages.map(([path, title, properties]) => ({ path, title, properties })));
	return { notices, problems: problems.map(({ path, field, message }) => `${path}${field ? ` ${field}` : ''}: ${message}`) };
};

describe('readNotices', () => {
	it('adds a notice named by its file, with an icon that fits its tone', () => {
		const { notices, problems } = read(
			['notices/Ongoing war.md', 'War', { icon: 'swords', tone: 'caution', text: '{page} is being fought.' }],
			['notices/Vandalised.md', 'Vandalised', { tone: 'critical' }]
		);
		expect([...notices.keys()]).toEqual([...builtInNotices.keys(), 'ongoing-war', 'vandalised']);
		expect(notices.get('ongoing-war')).toEqual({ id: 'ongoing-war', title: 'War', icon: 'swords', tone: 'caution', text: '{page} is being fought.', path: 'notices/Ongoing war.md' });
		expect(notices.get('vandalised')).toMatchObject({ icon: 'octagon-alert', text: undefined });
		expect(problems).toEqual([]);
	});

	it('replaces a shipped notice, which fills in what the note leaves out', () => {
		const { notices } = read(['notices/stub.md', 'Seedling', { text: 'Barely begun.' }], ['notices/Outdated.md', 'Outdated', { tone: 'critical' }], ['Notices/disputed.md', 'Disputed', {}]);
		expect(notices.get('stub')).toEqual({ ...builtInNotices.get('stub'), title: 'Seedling', text: 'Barely begun.', path: 'notices/stub.md' });
		expect(notices.get('outdated')).toMatchObject({ tone: 'critical', icon: 'octagon-alert', text: builtInNotices.get('outdated')!.text });
		expect(notices.get('disputed')).toEqual({ ...builtInNotices.get('disputed'), path: 'Notices/disputed.md' });
		expect(notices.size).toBe(builtInNotices.size);
	});

	it.each([
		['a note elsewhere', 'meta/Stub.md', { tone: 'critical' }],
		["the folder's index", 'notices/index.md', { text: 'How we use notices.' }],
		['a note that sets none of its fields', 'notices/Guidelines.md', { tags: ['meta'] }]
	])('reads nothing from %s', (_case, path, properties) => {
		expect(read([path, 'Page', properties])).toEqual({ notices: builtInNotices, problems: [] });
	});

	it('keeps a notice whose settings it cannot read, and says what is wrong with each', () => {
		const { notices, problems } = read(['notices/raid.md', 'Raid', { tone: 'loud', icon: 'constructor', text: ['a'] }]);
		expect(notices.get('raid')).toMatchObject({ title: 'Raid', tone: 'info', icon: 'info', text: undefined });
		expect(problems).toEqual([
			'notices/raid.md tone: expected one of info, caution, critical, got "loud"',
			expect.stringMatching(/^notices\/raid\.md icon: expected one of book-open, .*, got "constructor"$/),
			'notices/raid.md text: expected text in quotes, got "a"'
		]);
	});

	it('takes the first of two notes with one name', () => {
		const { notices, problems } = read(['notices/on going.md', 'B', { tone: 'info' }], ['notices/On-going.md', 'A', { tone: 'info' }]);
		expect(notices.get('on-going')?.title).toBe('A');
		expect(problems).toEqual(['notices/on going.md: defines the notice "on-going", which notices/On-going.md already defines']);
	});

	it('takes nothing from a password-protected note, and leaves the shipped notice', () => {
		const { notices, problems } = read(['notices/stub.md', 'Secret', { password_group: 'staff', text: 'Hidden.' }]);
		expect(notices).toEqual(builtInNotices);
		expect(problems).toEqual(['notices/stub.md: is password-protected, so it doesn\'t define the notice "stub"']);
	});
});

describe('pageNotices', () => {
	const ids = (notices: unknown, metadataFields?: string[]) => {
		const found = pageNotices({ path: 'Vessa.md', properties: { notices } }, builtInNotices, metadataFields);
		return [found.notices.map(({ id }) => id), found.problems.map(({ message }) => message)];
	};

	it.each([
		['a list, in its order and each once', ['outdated', 'stub', 'Outdated'], ['outdated', 'stub']],
		['a name without a list', 'stub', ['stub']],
		['a name as its title spells it', ['Needs sources'], ['needs-sources']],
		['nothing', null, []],
		['a blank item', ['', null, 'stub'], ['stub']]
	])('reads %s', (_case, notices, expected) => {
		expect(ids(notices)).toEqual([expected, []]);
	});

	it('leaves out what no notice is called, and names it', () => {
		const [found, problems] = ids(['stubb', 'stub', 4]);
		expect(found).toEqual(['stub']);
		expect(problems).toEqual([expect.stringMatching(/^names "stubb", which isn't a notice; the notices are stub, outdated/), expect.stringMatching(/^names "4"/)]);
	});

	it('leaves the field alone in a vault that writes its metadata in it', () => {
		expect(ids(['city'], ['title', 'notices'])).toEqual([[], []]);
	});
});

describe('noticeText', () => {
	const said = (text: string, title?: string) => {
		const { value, fill } = noticeText(text, title);
		return fill(value);
	};

	it.each([
		['{page} moved. {page} is new; see {page}.', 'Vessa', 'Vessa moved. Vessa is new; see Vessa.'],
		['{page} moved. {page} is new; see {page}.', undefined, 'This page moved. This page is new; see this page.'],
		['Ask about {page}', "$& {page} $'", "Ask about $& {page} $'"],
		['Barely begun.', 'Vessa', 'Barely begun.'],
		['Old. [[Guide|{page}]] and `{page}`, or [[Guide|{page}]].', undefined, 'Old. [[Guide|This page]] and `this page`, or [[Guide|this page]].']
	])('puts the title in %j', (text, title, expected) => {
		expect(said(text, title)).toBe(expected);
	});
});
