import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setOs } from "../../lib/shortcuts";
import { TooltipProvider } from "../../ui";
import { CommandBlock } from "../../ui/CommandBlock";

const block = (props: Partial<Parameters<typeof CommandBlock>[0]> = {}) =>
  render(
    <TooltipProvider>
      <CommandBlock text="whoami" {...props} />
    </TooltipProvider>,
  );

afterEach(() => setOs("mac"));

describe("CommandBlock Send to terminal (design spec §2.2, RAV-89)", () => {
  it("has Copy alone without onSend", () => {
    block();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Copy"]);
  });

  it("puts Send to terminal before Copy, which keeps the last track", async () => {
    const onSend = vi.fn();
    const user = userEvent.setup();
    block({ onSend });
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Send to terminal", "Copy"]);
    await user.click(screen.getByRole("button", { name: "Send to terminal" }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("⌘↵ sends while focus is in the block; Ctrl+↵ does not on macOS", async () => {
    const onSend = vi.fn();
    const user = userEvent.setup();
    block({ onSend });
    screen.getByRole("button", { name: "Copy" }).focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSend).toHaveBeenCalledTimes(1);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("is Ctrl+↵ on Linux", async () => {
    setOs("linux");
    const onSend = vi.fn();
    const user = userEvent.setup();
    block({ onSend });
    screen.getByRole("button", { name: "Copy" }).focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("names the key in its tooltip", async () => {
    const user = userEvent.setup();
    block({ onSend: vi.fn() });
    await user.hover(screen.getByRole("button", { name: "Send to terminal" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Send to terminal⌘↵");
  });
});
