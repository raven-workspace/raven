import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "../../ui";

const NOTE = "Reaches another network. Network marks it as needing a tunnel until you add one.";

function Harness({ initial = false, onChange }: { initial?: boolean; onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState(initial);
  return (
    <Switch
      on={on}
      onChange={(next) => {
        setOn(next);
        onChange?.(next);
      }}
      label="Dual-homed"
      note={NOTE}
    />
  );
}

const sw = () => screen.getByRole("switch", { name: "Dual-homed" });

describe("Switch", () => {
  it("is a button with role switch, named by its label and described by its note", () => {
    render(<Harness />);
    expect(sw().tagName).toBe("BUTTON");
    expect(sw()).toHaveAttribute("type", "button");
    expect(sw()).toHaveAttribute("aria-checked", "false");
    expect(sw()).toHaveAccessibleDescription(NOTE);
  });

  it("has no note, and no description, when none is given", () => {
    render(<Switch on={false} onChange={() => {}} label="Clear terminal history on lock" />);
    const s = screen.getByRole("switch", { name: "Clear terminal history on lock" });
    expect(s).not.toHaveAttribute("aria-describedby");
    expect(document.querySelector(".switch-row__note")).toBeNull();
  });

  it("flips on a click", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(sw());
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(sw()).toHaveAttribute("aria-checked", "true");
    await user.click(sw());
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(sw()).toHaveAttribute("aria-checked", "false");
  });

  it("flips once when its label is clicked", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByText("Dual-homed"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(sw()).toHaveAttribute("aria-checked", "true");
  });

  it("does not flip when its note is clicked", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByText(NOTE));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("flips with Space and with Enter", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    expect(sw()).toHaveFocus();
    await user.keyboard(" ");
    expect(sw()).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{Enter}");
    expect(sw()).toHaveAttribute("aria-checked", "false");
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("does not flip while disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Switch on={false} onChange={onChange} label="Dual-homed" disabled />);
    await user.click(screen.getByRole("switch"));
    await user.click(screen.getByText("Dual-homed"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps its own type, role and state over a caller's attributes", () => {
    const forced = { type: "submit", role: "checkbox", "aria-checked": true } as object;
    render(<Switch on={false} onChange={() => {}} label="Dual-homed" {...forced} />);
    expect(sw()).toHaveAttribute("type", "button");
    expect(sw()).toHaveAttribute("aria-checked", "false");
  });

  it("looks disabled when disabled: faint, and the pointer says no, on the switch and its label", () => {
    const scss = readFileSync("src/ui/Switch.scss", "utf8");
    expect(scss).toMatch(/&:disabled \{[^}]*cursor:\s*not-allowed;/);
    expect(scss).toMatch(/\.switch:disabled \+ \.switch-row__label \{[^}]*color:\s*var\(--faint\);[^}]*cursor:\s*not-allowed;/);
  });

  it("keeps a caller's own description alongside the note", () => {
    render(
      <>
        <p id="extra">Exam sims only</p>
        <Switch on={false} onChange={() => {}} label="Dual-homed" note={NOTE} aria-describedby="extra" />
      </>,
    );
    expect(sw()).toHaveAccessibleDescription(`Exam sims only ${NOTE}`);
  });

  it("slides in 120ms and not at all under reduced motion (design §6.2)", () => {
    const scss = readFileSync("src/ui/Switch.scss", "utf8");
    const tokens = readFileSync("src/styles/tokens.css", "utf8");
    expect(tokens).toMatch(/--duration-switch:\s*120ms;/);
    expect(tokens).toMatch(/--ease-switch:\s*ease;/);
    const block = (sel: string) => {
      const start = scss.indexOf(`${sel} {`);
      expect(start).toBeGreaterThan(-1);
      let depth = 0;
      for (let i = scss.indexOf("{", start); i < scss.length; i++) {
        if (scss[i] === "{") depth++;
        else if (scss[i] === "}" && --depth === 0) return scss.slice(start, i + 1);
      }
      return "";
    };
    for (const sel of [".switch", ".switch__knob"]) {
      const rule = block(sel);
      expect(rule).toMatch(/transition-duration:\s*var\(--duration-switch\)/);
      expect(rule).toMatch(/transition-timing-function:\s*var\(--ease-switch\)/);
      expect(rule).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*transition-property:\s*none;/);
    }
    expect(block(".switch__knob")).toMatch(/transform:\s*translateX\(14px\)/);
  });
});
