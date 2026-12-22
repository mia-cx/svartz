import { getContext, setContext } from 'svelte';

/** Whether a callout's title is only the type's own name, which the pipeline fills in when the author wrote none. */
export const isUntitled = (type: string, title = '') => title.trim().toLowerCase() === type;

type OpenImage = (thumbnail: HTMLButtonElement) => void;

const GALLERY = Symbol('gallery');

/** Tell the images rendered below this component that they are a gallery's, and what opens one. */
export const provideGallery = (open: OpenImage) => setContext(GALLERY, open);

/** What opens an image in the gallery around this component, or undefined outside one. */
export const galleryAround = () => getContext<OpenImage | undefined>(GALLERY);
