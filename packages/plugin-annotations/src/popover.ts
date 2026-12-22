/**
 * Popovers for comments: the browser's own, or, where it has none (Safari before 17), elements that behave the same.
 * An open one has `data-open`, for styles and checks alike, because a browser without popovers rejects `:popover-open`.
 */
const OPEN = "data-open";

/** Whether the browser has popovers. */
const native = () => "popover" in HTMLElement.prototype;

export interface Popover {
  readonly isOpen: () => boolean;
  readonly show: () => void;
  readonly hide: () => void;
}

export interface PopoverOptions {
  /**
   * The button that opens and closes it. With one, it is an `auto` popover: it also closes on Escape, on a click
   * outside it, and when another one opens. Without, it is `manual`: only `show` and `hide` do anything.
   */
  readonly opener?: HTMLElement;
  /** Called after it opened or closed. */
  readonly onToggle?: (open: boolean) => void;
  /** Aborted when the page is done with it. */
  readonly signal: AbortSignal;
}

/** Closes the open one that has an opener, where the browser doesn't keep track itself. */
let hideOpen: (() => void) | undefined;

/** Makes `node`, which has an `id` when there is an `opener`, a popover. */
export function popoverOn(node: HTMLElement, { opener, onToggle, signal }: PopoverOptions): Popover {
  const isOpen = () => node.hasAttribute(OPEN);
  opener?.setAttribute("popovertarget", node.id);

  if (native()) {
    node.popover = opener ? "auto" : "manual";
    node.addEventListener("beforetoggle", (event) => node.toggleAttribute(OPEN, event.newState === "open"), { signal });
    node.addEventListener("toggle", (event) => onToggle?.(event.newState === "open"), { signal });
    return {
      isOpen,
      show: () => { if (!isOpen()) node.showPopover?.(); },
      hide: () => { if (isOpen()) node.hidePopover?.(); },
    };
  }

  let listening: AbortController | undefined;
  /** It closed, or its page went: nothing here is about it any more. */
  const forget = () => {
    listening?.abort();
    if (hideOpen === hide) hideOpen = undefined;
  };
  const hide = () => {
    if (!isOpen()) return;
    forget();
    const focused = node.contains(document.activeElement);
    node.removeAttribute(OPEN);
    opener?.setAttribute("aria-expanded", "false");
    if (focused) opener?.focus();
    onToggle?.(false);
  };
  const show = () => {
    if (isOpen()) return;
    if (opener) {
      hideOpen?.();
      hideOpen = hide;
      listening = dismissal([node, opener], hide);
    }
    node.setAttribute(OPEN, "");
    opener?.setAttribute("aria-expanded", "true");
    onToggle?.(true);
  };
  opener?.setAttribute("aria-expanded", "false");
  opener?.addEventListener("click", () => (isOpen() ? hide() : show()), { signal });
  signal.addEventListener("abort", forget);
  return { isOpen, show, hide };
}

/** Calls `hide` on Escape, and on a press that starts and ends outside `inside`, until aborted. A press that scrolls ends in no `pointerup`. */
function dismissal(inside: readonly HTMLElement[], hide: () => void): AbortController {
  const controller = new AbortController();
  const { signal } = controller;
  // Escape and clicks belong to a modal dialog on top, such as sign-in.
  const covered = () => document.querySelector(":modal") !== null;
  const outside = (target: EventTarget | null) => target instanceof Element && !inside.some((element) => element.contains(target));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !covered()) hide();
  }, { signal });
  let pressed: EventTarget | null = null;
  document.addEventListener("pointerdown", ({ target }) => { pressed = target; }, { signal });
  document.addEventListener("pointerup", ({ target }) => {
    if (outside(pressed) && outside(target) && !covered()) hide();
  }, { signal });
  return controller;
}

/** Puts the popover `node` at viewport point (`left`, `top`), where it scrolls with the page. */
export function moveTo(node: HTMLElement, left: number, top: number): void {
  // The browser places its own against the document. Ours sit where they are in the page, so against what holds them.
  const origin = native() ? new DOMRect(-scrollX, -scrollY) : node.offsetParent?.getBoundingClientRect() ?? new DOMRect();
  node.style.left = `${left - origin.left}px`;
  node.style.top = `${top - origin.top}px`;
}
