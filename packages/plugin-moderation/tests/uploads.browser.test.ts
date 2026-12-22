import "@svartz/auth/browser.css";
import "../src/browser.css";
import type { Identity } from "@svartz/auth";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { ALAN } from "./data";

declare module "vitest/browser" {
  interface BrowserCommands {
    resetSite(): Promise<void>;
    moreUploads(count: number): Promise<void>;
    uploadedImage(): Promise<string>;
    pageAs(person: Identity, path: string): Promise<string | null>;
  }
}

const GRACE_PAGE = "/notes/-/dashboard/moderation/suspensions/?handle=grace";
let went: Promise<void> | undefined;

/** Show Alan the page at `path` in place of this one, as going there does. */
async function open(path: string) {
  document.body.innerHTML = `<main style="padding: 16px">${await commands.pageAs(ALAN, path)}</main>`;
}

/** A `method="get"` form goes where the browser would, by the address the browser would build. */
function onsubmit(event: SubmitEvent) {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const button = event.submitter as HTMLButtonElement;
  const to = new URL(button.hasAttribute("formaction") ? button.formAction : form.action);
  to.search = new URLSearchParams(new FormData(form, button) as unknown as Record<string, string>).toString();
  went = open(`${to.pathname}${to.search}`);
}

beforeEach(async () => {
  await commands.resetSite();
  document.addEventListener("submit", onsubmit);
});
afterEach(() => {
  document.removeEventListener("submit", onsubmit);
  document.body.innerHTML = "";
});

const press = async (name: string) => {
  await page.getByRole("button", { name }).first().click();
  await went;
};

it("keeps what is ticked while the moderator looks at a picture, up to the question before removing, and through Cancel", async () => {
  await commands.moreUploads(2);
  await page.viewport(360, 800);
  await open(GRACE_PAGE);
  const boxes = () => page.getByRole("checkbox", { name: /^Image uploaded/ });
  expect(boxes().elements()).toHaveLength(3);
  const ticked = () => boxes().elements().map((box) => (box as HTMLInputElement).checked);

  await boxes().nth(1).click();
  await userEvent.click(boxes().nth(2));
  await press("Show image");

  await expect.element(page.getByRole("img", { name: "The uploaded image" })).toBeInTheDocument();
  expect(ticked()).toEqual([false, true, true]);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  for (const target of document.querySelectorAll<HTMLElement>(".sv-moderation-uploads :is(button, .sv-moderation-choice, nav a)")) {
    expect(target.getBoundingClientRect().height, target.outerHTML).toBeGreaterThanOrEqual(24);
  }
  await press("Hide image");
  expect([page.getByRole("img").elements().length, ticked()]).toEqual([0, [false, true, true]]);

  await press("Remove selected files");
  await expect.element(page.getByRole("heading", { name: "Remove 2 files?" })).toBeVisible();
  await expect.element(page.getByText("Used on pages that aren't @grace's: Garden")).toBeVisible();
  const cancel = new URL((page.getByRole("link", { name: "Cancel" }).element() as HTMLAnchorElement).href);
  await open(`${cancel.pathname}${cancel.search}`);
  expect(ticked()).toEqual([false, true, true]);
});
