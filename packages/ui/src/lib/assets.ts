import { attachmentPath } from '@svartz/core';
import { mediaUrl, parseMediaReference } from '@svartz/plugins/media';

/**
 * The published URL of an attachment named in a note's frontmatter (`cover: hero.jpg`,
 * `image: portrait.svg`), or of an upload (`image: media:<hash>.png`); external URLs
 * pass through. Undefined when the vault didn't publish it. Resolves like the pipeline, which publishes attachments named by
 * top-level `image`, `cover`, and `socialImage`: relative to the note's file, then
 * from the vault root, then by a basename only one attachment has.
 */
export function assetHref(
	vault: { readonly routes: { readonly mountPath: string }; readonly assets: readonly { readonly path: string }[] },
	note: { readonly path: string },
	name: string
): string | undefined {
	if (/^[a-z]+:\/\//i.test(name)) return name;
	const media = parseMediaReference(name);
	if (media) return mediaUrl(vault.routes.mountPath, media.name);
	const path = attachmentPath(vault.assets.map((asset) => asset.path), note.path, name);
	// Asset paths are file names as written, so `Map #2.png` needs encoding to stay one file.
	return path ? `${vault.routes.mountPath}/${path.split('/').map(encodeURIComponent).join('/')}` : undefined;
}
