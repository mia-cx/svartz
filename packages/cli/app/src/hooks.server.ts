import { building } from '$app/environment';
import { sequence } from '@sveltejs/kit/hooks';
import type { Handle } from '@sveltejs/kit';
import { svartzHandle } from 'virtual:svartz/server';
import { decodable } from './decodable.js';

const keepAddressesDecodable: Handle = async ({ event, resolve }) => {
	// Asked here, since SvelteKit sets it after it loads this file.
	if (!building) return resolve(event);
	const broken = new Set<string>();
	const response = await resolve(event, { transformPageChunk: ({ html }) => decodable(html, (address) => broken.add(address)) });
	for (const address of broken) {
		console.warn(`[svartz] ${decodeURI(event.url.pathname)} has the address ${address}, which can't be read. Write % as %25 in it`);
	}
	return response;
};

// Plugin requests under /_svartz/<id>/ answer before page handling; everything else passes through.
export const handle: Handle = sequence(svartzHandle, keepAddressesDecodable);
