import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { HostsCombobox, type ComboboxHost } from "../../ui/index";

const HOSTS: ComboboxHost[] = [
  { id: "h1", name: "forge", ip: "198.51.100.42" },
  { id: "h2", name: "web02", ip: "198.51.100.51" },
  { id: "h3", name: "db01", ip: "198.51.100.60" },
];

/** The combobox with its links held in state, as the form holds them; `spy` hears every change. */
function Harness({ start = [] as string[], spy = vi.fn() }) {
  const [linked, setLinked] = useState(start);
  return (
    <HostsCombobox
      hosts={HOSTS}
      linked={linked}
      onLinked={(ids) => {
        spy(ids);
        setLinked(ids);
      }}
    />
  );
}

const combo = () => screen.getByRole("combobox", { name: "Hosts" });
const input = () => screen.getByRole("textbox", { name: "Find a host" });
const options = () => within(screen.getByRole("listbox", { name: "Hosts" })).getAllByRole("option");
const highlighted = () => options().find((o) => o.id === input().getAttribute("aria-activedescendant"));
const tags = () => [...combo().querySelectorAll(".hosts-combobox__tag")].map((t) => t.textContent);

describe("HostsCombobox (design §2.5, Hosts field)", () => {
  it("has the combobox, input, listbox and option roles", async () => {
    const user = userEvent.setup();
    render(<Harness start={["h1"]} />);
    const label = screen.getByText("Hosts");
    expect(combo()).toHaveAttribute("aria-labelledby", label.id);
    expect(combo()).toHaveAttribute("aria-haspopup", "listbox");
    expect(combo()).toHaveAttribute("aria-expanded", "false");
    expect(input()).toHaveAttribute("aria-autocomplete", "list");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(input());
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("listbox", { name: "Hosts" });
    expect(list).toHaveAttribute("aria-multiselectable", "true");
    expect(input()).toHaveAttribute("aria-controls", list.id);
    // Board order, each with its IP; the linked one is selected.
    expect(options().map((o) => o.textContent)).toEqual(["forge 198.51.100.42", "web02 198.51.100.51", "db01 198.51.100.60"]);
    expect(options().map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  });

  it("shows a tag per linked host with an Unlink button, and the placeholder only when none is linked", async () => {
    const user = userEvent.setup();
    render(<Harness start={["h2", "h1"]} />);
    expect(tags()).toEqual(["web02", "forge"]);
    expect(input()).not.toHaveAttribute("placeholder");
    await user.click(screen.getByRole("button", { name: "Unlink web02" }));
    await user.click(screen.getByRole("button", { name: "Unlink forge" }));
    expect(tags()).toEqual([]);
    expect(input()).toHaveAttribute("placeholder", "Link hosts");
  });

  it("↑↓ move, ↩ links and unlinks the highlighted host and keeps the list open", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness start={["h1"]} spy={spy} />);
    input().focus();
    await user.keyboard("{ArrowDown}");
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    expect(highlighted()).toHaveTextContent("forge");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(highlighted()).toHaveTextContent("db01");
    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toHaveTextContent("web02");

    await user.keyboard("{Enter}");
    expect(spy).toHaveBeenLastCalledWith(["h1", "h2"]);
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    expect(highlighted()).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(spy).toHaveBeenLastCalledWith(["h1"]);
    expect(combo()).toHaveAttribute("aria-expanded", "true");
  });

  it("typing opens the list and filters by name or IP; a pick clears the query", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    input().focus();
    await user.keyboard("db");
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    expect(options().map((o) => o.textContent)).toEqual(["db01 198.51.100.60"]);
    await user.clear(input());
    await user.keyboard("100.51");
    expect(options().map((o) => o.textContent)).toEqual(["web02 198.51.100.51"]);
    await user.keyboard("{Enter}");
    expect(spy).toHaveBeenLastCalledWith(["h2"]);
    expect(input()).toHaveValue("");
    expect(options()).toHaveLength(3);
    expect(highlighted()).toHaveTextContent("web02");
  });

  it("a click on a row toggles it and keeps the list open and the input focused", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.click(input());
    await user.click(options()[2]!);
    expect(spy).toHaveBeenLastCalledWith(["h3"]);
    expect(input()).toHaveFocus();
    expect(combo()).toHaveAttribute("aria-expanded", "true");
  });

  it("⌫ in the empty input unlinks the last tag", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness start={["h1", "h3"]} spy={spy} />);
    input().focus();
    await user.keyboard("x{Backspace}");
    expect(spy).not.toHaveBeenCalled();
    await user.keyboard("{Backspace}");
    expect(spy).toHaveBeenLastCalledWith(["h1"]);
    expect(tags()).toEqual(["forge"]);
  });

  it("⌫ unlinks the last tag drawn, never a link to a host not in the list (hosts still loading)", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness start={["h1", "gone"]} spy={spy} />);
    input().focus();
    await user.keyboard("{Backspace}");
    expect(spy).toHaveBeenLastCalledWith(["gone"]);
    await user.keyboard("{Backspace}");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("the tag's name carries the title, not the unlink button", () => {
    render(<Harness start={["h1"]} />);
    const unlink = screen.getByRole("button", { name: "Unlink forge" });
    expect(unlink.closest("[title]")).toBeNull();
    expect(screen.getByTitle("forge")).toHaveTextContent("forge");
  });

  it("Esc closes the list and does nothing else", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={(e) => e.key === "Escape" && outer(e.defaultPrevented)}>
        <Harness start={["h1"]} spy={spy} />
      </div>,
    );
    await user.click(input());
    await user.keyboard("we");
    await user.keyboard("{Escape}");
    expect(combo()).toHaveAttribute("aria-expanded", "false");
    expect(spy).not.toHaveBeenCalled();
    expect(input()).toHaveValue("we");
    expect(input()).toHaveFocus();
    // The Esc that closed the list is spent: anything around it sees it handled.
    expect(outer).toHaveBeenCalledWith(true);
  });

  it("↩ never reaches the form around it", async () => {
    const user = userEvent.setup();
    const outer = vi.fn();
    render(
      <div onKeyDown={(e) => e.key === "Enter" && outer()}>
        <Harness />
      </div>,
    );
    input().focus();
    await user.keyboard("{Enter}");
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Enter}");
    expect(outer).not.toHaveBeenCalled();
  });

  it("closes when focus leaves", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <button type="button">after</button>
      </>,
    );
    await user.click(input());
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(combo()).toHaveAttribute("aria-expanded", "false");
  });

  it("names the tag's X with the verb it is given, and shows a shortened host's full name on the tag", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<HostsCombobox label="Affected hosts" removeVerb="Remove" hosts={[{ ...HOSTS[0]!, title: "forge.example.test" }]} linked={["h1"]} onLinked={spy} />);
    expect(screen.getByText("forge")).toHaveAttribute("title", "forge.example.test");
    expect(screen.queryByRole("button", { name: "Unlink forge" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove forge" }));
    expect(spy).toHaveBeenCalledWith([]);
  });
});
