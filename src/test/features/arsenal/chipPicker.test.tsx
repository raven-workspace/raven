import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChipPicker } from "../../../features/arsenal/ChipPicker/ChipPicker";
import type { ChipOption } from "../../../features/arsenal/ChipPicker/ChipPicker";

const OPTIONS: ChipOption[] = [
  { id: null, name: "No credential" },
  { id: "c1", name: "admin" },
  { id: "c2", name: "j.doe" },
  { id: "c3", name: "m.okafor" },
];

const picker = (value: string | null) => (
  <ChipPicker options={OPTIONS} value={value} onPick={vi.fn()} label="Fill with credential" listLabel="Fill with credential…" title="Credential" prefix="Cred" />
);

const highlighted = () => screen.getByRole("option", { selected: true });

describe("ChipPicker", () => {
  it("an open list follows a value that arrives after it opened (RAV-60)", async () => {
    const user = userEvent.setup();
    const { rerender } = render(picker(null));
    const chip = screen.getByRole("button", { name: "Fill with credential" });
    await user.click(chip);
    expect(highlighted()).toHaveTextContent("No credential");
    rerender(picker("c3"));
    expect(highlighted()).toHaveTextContent("m.okafor");
    expect(chip).toHaveAttribute("aria-activedescendant", highlighted().id);
  });

  it("once the user moves the highlight, a new value leaves it where they put it (RAV-60)", async () => {
    const user = userEvent.setup();
    const { rerender } = render(picker(null));
    const chip = screen.getByRole("button", { name: "Fill with credential" });
    await user.click(chip);
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toHaveTextContent("admin");
    rerender(picker("c3"));
    expect(highlighted()).toHaveTextContent("admin");
    expect(chip).toHaveAttribute("aria-activedescendant", highlighted().id);
  });

  it("every picker marks the current value with a check that stays while the highlight moves (RAV-341, design §6.5)", async () => {
    const user = userEvent.setup();
    render(picker("c2"));
    await user.click(screen.getByRole("button", { name: "Fill with credential" }));
    const current = screen.getByRole("option", { name: "j.doe" });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(current.querySelector(".chip-picker__check svg")).not.toBeNull();
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toHaveTextContent("m.okafor");
    expect(highlighted().querySelector(".chip-picker__check svg")).toBeNull();
    expect(current.querySelector(".chip-picker__check svg")).not.toBeNull();
    expect(screen.getAllByRole("option").filter((o) => o.hasAttribute("aria-current"))).toEqual([current]);
  });

  it("rows get as many detail cells as the option with the most (RAV-341)", async () => {
    const user = userEvent.setup();
    const options: ChipOption[] = [{ id: null, name: "No credential" }, { id: "c1", name: "admin", detail: "password", detail2: "valid" }];
    render(<ChipPicker options={options} value={null} onPick={vi.fn()} label="Cred" listLabel="Creds" title="Credential" prefix="Cred" />);
    await user.click(screen.getByRole("button", { name: "Cred" }));
    for (const row of screen.getAllByRole("option")) expect(row.querySelectorAll(".chip-picker__detail")).toHaveLength(2);
  });

  it("a list with no details has no detail cells (RAV-341)", async () => {
    const user = userEvent.setup();
    render(picker(null));
    await user.click(screen.getByRole("button", { name: "Fill with credential" }));
    for (const row of screen.getAllByRole("option")) expect(row.querySelector(".chip-picker__detail")).toBeNull();
  });
});
