/**
 * Makes the test browser one without popovers or `checkVisibility`, as Safari 16 is, before any script loads. The
 * browser test configs of `auth`, `plugin-annotations` and `plugin-moderation` run every test a second time with it.
 */
for (const name of ["popover", "showPopover", "hidePopover", "togglePopover"]) Reflect.deleteProperty(HTMLElement.prototype, name);
for (const name of ["popoverTargetElement", "popoverTargetAction"]) Reflect.deleteProperty(HTMLButtonElement.prototype, name);
Reflect.deleteProperty(Element.prototype, "checkVisibility");
Reflect.deleteProperty(globalThis, "ToggleEvent");

// A browser throws on a selector it doesn't know, wherever it is asked.
const refuse = (prototype: object, name: string) => {
  const ask = Reflect.get(prototype, name) as (this: unknown, selector: string) => unknown;
  Reflect.set(prototype, name, function (this: unknown, selector: string) {
    if (String(selector).includes(":popover-open")) throw new DOMException(`'${selector}' is not a valid selector`, "SyntaxError");
    return ask.call(this, selector);
  });
};
for (const name of ["matches", "closest"]) refuse(Element.prototype, name);
for (const { prototype } of [Element, Document, DocumentFragment]) for (const name of ["querySelector", "querySelectorAll"]) refuse(prototype, name);

export {};
