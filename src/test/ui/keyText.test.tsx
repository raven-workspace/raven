import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setOs, shortcut } from "../../lib/shortcuts";
import { HintUnit } from "../../ui/HintLine";
import { KeyText } from "../../ui/KeyText";

describe("KeyText: Shift is drawn as Phosphor's ArrowFatUp and read as ⇧ (RAV-184)", () => {
  afterEach(() => setOs("mac"));

  it("draws Shift as an icon hidden from screen readers, and hands them ⇧, which they say as shift", () => {
    setOs("mac");
    const { container } = render(<KeyText keys={shortcut("⌘⇧C")} />);
    const icon = container.querySelector("svg.key-text__shift")!;
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".key-text__spoken")).toHaveTextContent("⇧");
    // The ⇧ character is never drawn: only the spoken copy holds it.
    expect(container.textContent).toBe("⌘⇧C");
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });

  it("keeps the order the definition writes (⇧⌘Z)", () => {
    setOs("mac");
    const { container } = render(<KeyText keys={shortcut("⇧⌘Z")} />);
    const kids = [...container.querySelector(".key-text")!.childNodes].map((n) => (n.nodeName === "svg" ? "icon" : n.textContent));
    expect(kids).toEqual(["icon", "⇧", "⌘Z"]);
  });

  it("is plain text when there is no Shift", () => {
    setOs("mac");
    const { container } = render(<KeyText keys={shortcut("⌘K")} />);
    expect(container.innerHTML).toBe("⌘K");
  });

  it("is plain text on Linux, which names Shift in words", () => {
    setOs("linux");
    const { container } = render(<KeyText keys={shortcut("⌘⇧C")} />);
    expect(container.innerHTML).toBe("Ctrl+Alt+C");
  });

  it("draws a hint's key cap", () => {
    setOs("mac");
    const { container } = render(<HintUnit hint={{ keys: shortcut("⌘⇧C"), label: "capture", priority: 1 }} />);
    expect(container.querySelector("kbd svg.key-text__shift")).not.toBeNull();
    expect(screen.getByText("capture")).toBeInTheDocument();
  });
});
