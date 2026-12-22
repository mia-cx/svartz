import { getContext, setContext } from 'svelte';

type OpenImage = (thumbnail: HTMLButtonElement) => void;

const GALLERY = Symbol('gallery');

/** Tell the images rendered below this component that they are a gallery's, and what opens one. */
export const provideGallery = (open: OpenImage) => setContext(GALLERY, open);

/** What opens an image in the gallery around this component, or undefined outside one. */
export const galleryAround = () => getContext<OpenImage | undefined>(GALLERY);
