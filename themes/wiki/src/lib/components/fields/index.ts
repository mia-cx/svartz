/** How each field kind shows in an infobox, by the kind's name. */
import type { Component } from 'svelte';
import Choice from './Choice.svelte';
import Colour from './Colour.svelte';
import DateValue from './DateValue.svelte';
import Media from './Media.svelte';
import NumberValue from './NumberValue.svelte';
import PageLinks from './PageLinks.svelte';
import type { FieldProps } from './props.js';
import Records from './Records.svelte';
import Text from './Text.svelte';
import WebAddress from './WebAddress.svelte';

const renderers = {
	text: Text,
	number: NumberValue,
	date: DateValue,
	link: PageLinks,
	links: PageLinks,
	choice: Choice,
	colour: Colour,
	url: WebAddress,
	media: Media,
	records: Records
};

/** Each component takes the value its own kind parses, which a lookup by name can't express. */
export const fieldRenderers = renderers as unknown as Readonly<Record<string, Component<FieldProps> | undefined>>;
