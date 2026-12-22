/**
 * The wiki's callouts as the editor's Split preview shows them: the Markdown through the preview's own renderer and
 * the theme's content components. A built page renders the same tree through the same components.
 */
import '@svartz/ui/base.css';
import '@svartz/ui/prose.css';
import { renderPreview } from '@svartz/plugins/preview';
import { composeThemes, type ThemeExtension } from '@svartz/theme-minimal/runtime';
import type { Component } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { afterEach, expect, it } from 'vitest';
import { resolveContentComponents, type ContentComponentProps } from '../../../../../packages/ui/src/lib/runtime/content-components.js';
import { mountContent } from '../../../../../packages/ui/src/lib/runtime/mount-content.svelte.js';
import { extensions as wiki } from '../runtime.js';

const NOTES = ['Alliance wars', 'Main', 'Palette'].map((title) => {
	const slug = title.toLowerCase().replace(' ', '-');
	return { slug, path: `${title}.md`, href: `/${slug}/`, title };
});

/** Stands in for every attachment, which the test server doesn't have. */
const PICTURE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/%3E";

let target: HTMLElement;
afterEach(() => target.remove());

async function show(markdown: string, extensions: readonly ThemeExtension[] = wiki) {
	target = Object.assign(document.createElement('div'), { className: 'sv-prose' });
	document.body.append(target);
	const components = composeThemes(extensions).components as Record<string, { default: Component<ContentComponentProps> }>;
	const attachments = ['before.svg', 'after.svg', 'plan.svg'];
	const html = await renderPreview(markdown, { notes: NOTES, attachments, linkResolution: 'shallowest', path: 'War.md', base: '', mountPath: '' });
	mountContent(target, resolveContentComponents({}, components)).render(html.replace(/src="[^"]+\.svg"/g, `src="${PICTURE}"`));
	await expect.poll(() => target.childElementCount).toBeGreaterThan(0);
}

/** The text a reader sees, on one line. */
const seen = () => target.innerText.replace(/\s+/g, ' ').trim();

it.each([
	['> [!main] [[Alliance wars]]', 'Main article: Alliance wars', ['/alliance-wars/']],
	['> [!see] [[Alliance wars]], [[Palette|the palette]]', 'See also: Alliance wars, the palette', ['/alliance-wars/', '/palette/']],
	['> [!main]\n> [[Alliance wars]]', 'Main article: Alliance wars', ['/alliance-wars/']],
	['> [!main] [[Main]]', 'Main article: Main', ['/main/']],
	['> [!see] See', 'See also: See', []]
])('shows %j as a line that links its pages', async (markdown, text, links) => {
	await show(markdown);

	expect(seen()).toBe(text);
	expect([...target.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(links);
	expect(target.querySelector('.sv-callout')).toBeNull();
});

it('shows a timeline in the written order, each date apart from its text, and keeps what has no date', async () => {
	await show('> [!timeline] The siege\n> Three days in all.\n>\n> - 2025-08-14: Walls go up\n> - Scouts arrive\n> - 2025-08-20 – 2025-08-22 Siege');

	expect(target.innerText.split(/\n+/).map((line) => line.trim()).filter(Boolean)).toEqual([
		'The siege', 'Three days in all.', '2025-08-14', 'Walls go up', 'Scouts arrive', '2025-08-20 – 2025-08-22', 'Siege'
	]);
	expect([...target.querySelectorAll('time')].map((time) => time.dateTime)).toEqual(['2025-08-14', '2025-08-20', '2025-08-22']);
});

const GALLERY = '> [!gallery]\n> ![[before.svg|Before the raid]]\n> ![[after.svg|After the raid]]\n> ![[plan.svg|300]]\n>\n> Shots by the *Lamplighters*.';

it('captions gallery images from their alt text, and keeps what is not an image', async () => {
	await show(GALLERY);

	expect(seen()).toBe('Before the raid After the raid Shots by the Lamplighters.');
	expect(page.getByRole('button').elements().map((tile) => tile.getAttribute('aria-label') ?? tile.querySelector('img')!.alt)).toEqual([
		'Before the raid', 'After the raid', 'View image'
	]);
});

it('opens, moves through and closes the lightbox by keyboard, and returns focus to the image shown', async () => {
	await show(GALLERY);
	/** Keys the page around the note hears: its shortcuts must not fire from inside the lightbox. */
	const heard: string[] = [];
	const listen = (event: KeyboardEvent) => heard.push(event.key);
	document.body.addEventListener('keydown', listen);

	page.getByRole('button', { name: 'Before the raid' }).element().focus();
	await userEvent.keyboard('{Enter}');
	const lightbox = page.getByRole('dialog', { name: 'Gallery' });
	await expect.element(lightbox.getByRole('img', { name: 'Before the raid' })).toBeVisible();
	await expect.element(lightbox).toHaveTextContent('1 of 3');
	await expect.element(lightbox.getByRole('button', { name: 'Close' })).toHaveFocus();
	heard.length = 0;

	await userEvent.keyboard('{ArrowRight}');
	await expect.element(lightbox.getByRole('img', { name: 'After the raid' })).toBeVisible();
	await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
	await expect.element(lightbox).toHaveTextContent('3 of 3');
	await userEvent.keyboard('{Home}{ArrowRight}{Escape}');

	await expect.element(lightbox).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'After the raid' })).toHaveFocus();
	expect(heard).toEqual([]);
	document.body.removeEventListener('keydown', listen);
});

it('leaves the images of a closed spoiler out of the lightbox until the reader opens it', async () => {
	await show('> [!gallery]\n> ![[before.svg|Before the raid]]\n>\n> > [!spoiler]\n> > ![[plan.svg|The plan]]\n>\n> ![[after.svg|After the raid]]');
	const lightbox = page.getByRole('dialog', { name: 'Gallery' });

	await page.getByRole('button', { name: 'Before the raid' }).click();
	await expect.element(lightbox).toHaveTextContent('1 of 2');
	await userEvent.keyboard('{ArrowRight}');
	await expect.element(lightbox.getByRole('img', { name: 'After the raid' })).toBeVisible();
	await userEvent.keyboard('{Escape}');

	target.querySelector('summary')!.click();
	await page.getByRole('button', { name: 'Before the raid' }).click();
	await userEvent.keyboard('{ArrowRight}');
	await expect.element(lightbox.getByRole('img', { name: 'The plan' })).toBeVisible();
	await expect.element(lightbox).toHaveTextContent('2 of 3');
});

it('keeps the links and titles of callouts inside a boxed callout', async () => {
	await show('> [!note] Sources\n> > [!see] [[Palette]]\n>\n> > [!timeline] The siege\n> > - 2025-08-14 Walls go up');

	expect(seen()).toBe('SOURCES See also: Palette The siege 2025-08-14 Walls go up');
});

it('keeps the title of a callout inside a hatnote', async () => {
	await show('> [!see]\n> [[Palette]]\n>\n> > [!timeline] The siege\n> > - 2025-08-14 Walls go up');

	expect(seen()).toBe('See also: Palette The siege 2025-08-14 Walls go up');
});

it('leaves a quote around a spoiler as a quote', async () => {
	await show('> The book ends at sea.\n>\n> > [!spoiler] The ending\n> > Everyone drowns.');

	expect(target.firstElementChild!.tagName).toBe('BLOCKQUOTE');
	expect(seen()).toBe('The book ends at sea. THE ENDING');
	expect(target.querySelectorAll('details')).toHaveLength(1);
});

it('hides a spoiler from readers, screen readers and in-page search until it is opened by keyboard', async () => {
	await show('Lead.\n\n> [!spoiler] The ending\n> The harbourmaster did it.');
	/** Whether the browser's own search finds `text`, from the top of the page. */
	const find = (text: string) => {
		getSelection()?.removeAllRanges();
		return (window as unknown as { find(text: string): boolean }).find(text);
	};
	const secret = page.getByText('The harbourmaster did it.');

	expect(seen()).toBe('Lead. THE ENDING');
	expect(secret.element().checkVisibility()).toBe(false);
	expect([find('Lead'), find('harbourmaster')]).toEqual([true, false]);

	target.querySelector('summary')!.focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(secret).toBeVisible();
	expect(find('harbourmaster')).toBe(true);

	await userEvent.keyboard('{Enter}');
	await expect.element(secret).not.toBeVisible();
	expect(find('harbourmaster')).toBe(false);
});

it('boxes every other callout, and all five in a theme without them', async () => {
	await show('> [!warning] Mind the gap\n> Really.');
	expect(target.querySelector('.sv-callout')?.getAttribute('data-callout')).toBe('warning');
	target.remove();

	await show(['main', 'see', 'timeline', 'gallery', 'spoiler'].map((type) => `> [!${type}]\n> - 2025-08-14: ${type} text`).join('\n\n'), []);
	const boxes = [...target.querySelectorAll<HTMLElement>('.sv-callout')];
	expect(boxes.map((box) => box.querySelector('.sv-callout-title-text')!.textContent)).toEqual(['Main', 'See', 'Timeline', 'Gallery', 'Spoiler']);
	expect(boxes.map((box) => box.querySelector<HTMLElement>('.sv-callout-body')!.innerText.trim())).toEqual(
		['main', 'see', 'timeline', 'gallery', 'spoiler'].map((type) => `2025-08-14: ${type} text`)
	);
});
