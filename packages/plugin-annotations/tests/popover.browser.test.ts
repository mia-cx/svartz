/** The popovers comments use, apart from comments: what one note's cards do to another's. */
import { afterEach, expect, it, vi } from "vitest";
import { popoverOn } from "../src/popover";

const pages: AbortController[] = [];
afterEach(() => {
  for (const page of pages.splice(0)) page.abort();
  document.body.innerHTML = "";
});

/** A card with its button, on a page of its own. */
function card(id: string) {
  const page = new AbortController();
  pages.push(page);
  const opener = Object.assign(document.createElement("button"), { type: "button" });
  const node = Object.assign(document.createElement("div"), { id, textContent: id });
  document.body.append(opener, node);
  const onToggle = vi.fn<(open: boolean) => void>();
  return { page, opener, node, onToggle, popover: popoverOn(node, { opener, onToggle, signal: page.signal }) };
}
/** The browser tells of its own popovers in a task of its own. */
const told = () => new Promise((resolve) => setTimeout(resolve, 50));

// Proves a card that is gone hears nothing more: its page may have been left, and its note's state with it.
it("says nothing to a card whose page was left when another opens", async () => {
  const [left, next] = [card("left"), card("next")];
  left.popover.show();
  await told();
  left.page.abort();
  left.opener.remove();
  left.node.remove();
  left.onToggle.mockClear();

  next.popover.show();
  await told();
  expect(left.onToggle).not.toHaveBeenCalled();
  expect(next.onToggle.mock.calls).toEqual([[true]]);
});

it("closes only the card that is open when another opens, and leaves that one open when an older page goes", async () => {
  const [first, second] = [card("first"), card("second")];
  first.popover.show();
  await told();
  second.popover.show();
  await told();
  expect([first.popover.isOpen(), second.popover.isOpen()]).toEqual([false, true]);
  expect(first.onToggle.mock.calls).toEqual([[true], [false]]);

  first.page.abort();
  const third = card("third");
  third.popover.show();
  await told();
  expect([second.popover.isOpen(), third.popover.isOpen()]).toEqual([false, true]);
  expect(first.onToggle).toHaveBeenCalledTimes(2);
});
