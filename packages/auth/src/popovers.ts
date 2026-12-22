/**
 * Remembers the open popovers `opener` sits in, such as a comment's card. Opening a modal dialog hides every `auto`
 * popover, so call this before `showModal()`, and what it returns once the dialog closed: they open again, outermost
 * first, and `opener` can take focus back. Does nothing in a browser without popovers (Safari before 17), which throws
 * on `:popover-open` and hides nothing.
 */
export function keepPopovers(opener: Element | undefined): () => void {
  if (!("popover" in HTMLElement.prototype)) return () => {};
  const popovers: HTMLElement[] = [];
  for (let node = opener?.closest<HTMLElement>(":popover-open"); node; node = node.parentElement?.closest<HTMLElement>(":popover-open")) {
    popovers.unshift(node);
  }
  return () => {
    for (const popover of popovers) if (popover.isConnected && !popover.matches(":popover-open")) popover.showPopover?.();
  };
}
