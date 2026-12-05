import { afterEach, describe, expect, it } from "vitest";
import { isPageTarget } from "../lib/keys";

afterEach(() => {
  document.body.innerHTML = "";
});

function el(html: string): Element {
  document.body.innerHTML = html;
  return document.body.firstElementChild!;
}

describe("isPageTarget", () => {
  it("is true with nothing focused, or on an element that is no control", () => {
    expect(isPageTarget(document.body)).toBe(true);
    expect(isPageTarget(null)).toBe(true);
    expect(isPageTarget(el("<p>text</p>"))).toBe(true);
    expect(isPageTarget(el('<main tabindex="-1">page</main>'))).toBe(true);
  });

  it("is false on every input, text fields and native checkbox, radio, range, file and button inputs alike", () => {
    for (const type of ["text", "search", "checkbox", "radio", "range", "file", "button", "submit", "color"]) {
      expect(isPageTarget(el(`<input type="${type}">`)), type).toBe(false);
    }
    expect(isPageTarget(el("<textarea></textarea>"))).toBe(false);
    expect(isPageTarget(el("<select></select>"))).toBe(false);
    expect(isPageTarget(el('<div role="textbox"></div>'))).toBe(false);
  });

  it("is false on buttons, links and anything inside an open menu or popover", () => {
    expect(isPageTarget(el("<button>Go</button>"))).toBe(false);
    expect(isPageTarget(el('<a href="/e/1">Open</a>'))).toBe(false);
    expect(isPageTarget(el('<div role="menu" tabindex="-1">menu</div>'))).toBe(false);
    const wrapped = el('<div data-radix-popper-content-wrapper><div tabindex="-1"><p>x</p></div></div>');
    expect(isPageTarget(wrapped.querySelector("p"))).toBe(false);
  });
});
