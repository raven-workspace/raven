import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LockButton } from "../features/workspace/LockButton/LockButton";
import { setOs } from "../lib/shortcuts";
import { TooltipProvider } from "../ui/Tooltip";

function mount() {
  const onLock = vi.fn();
  const onLockAndClear = vi.fn();
  render(
    <TooltipProvider>
      <LockButton onLock={onLock} onLockAndClear={onLockAndClear} />
    </TooltipProvider>,
  );
  return { onLock, onLockAndClear, button: screen.getByRole("button", { name: "Lock" }) };
}

describe("the rail's Lock button (design spec §1.2, RAV-83)", () => {
  it("a click locks, and opens no menu", async () => {
    const { onLock, onLockAndClear, button } = mount();
    await userEvent.click(button);
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(onLockAndClear).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("its context menu offers Lock and Lock and clear with their keys, and Lock and clear locks and clears", async () => {
    setOs("mac");
    const { onLock, onLockAndClear, button } = mount();
    fireEvent.contextMenu(button);
    const menu = await screen.findByRole("menu", { name: "Lock" });
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Lock⌘L", "Lock and clear⌥⌘L"]);
    expect(items[0]).toHaveFocus();
    expect(menu).toBeInTheDocument();
    await userEvent.click(items[1]!);
    expect(onLockAndClear).toHaveBeenCalledTimes(1);
    expect(onLock).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("shows Linux's keys on Linux", async () => {
    setOs("linux");
    const { button } = mount();
    fireEvent.contextMenu(button);
    await screen.findByRole("menu");
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["LockCtrl+L", "Lock and clearCtrl+Alt+Shift+L"]);
    setOs("mac");
  });

  it("opens from the keyboard's menu key and ⇧F10, ↑↓ walk it, and Esc gives focus back to the button", async () => {
    const user = userEvent.setup();
    const { onLock, onLockAndClear, button } = mount();
    button.focus();
    await user.keyboard("{ContextMenu}");
    await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Lock and clear/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");
    await user.keyboard("{Enter}");
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(onLockAndClear).not.toHaveBeenCalled();
  });
});
