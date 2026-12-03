import { useState } from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MaskedSecret } from "../features/credentials/MaskedSecret/MaskedSecret";
import { useRevealSelected } from "../features/credentials/useRevealSelected";
import { revealRow } from "../lib/revealRow";

vi.mock("../lib/revealRow", () => ({ revealRow: vi.fn() }));

function List({ selectedId, empty = false }: { selectedId?: string; empty?: boolean }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useRevealSelected(box, selectedId, () => 40);
  if (empty) return <p>Nothing yet</p>;
  return (
    <div ref={setBox} data-testid="box">
      <table>
        <tbody>
          {["a", "b"].map((id) => (
            <tr key={id} data-id={id} aria-selected={id === selectedId}>
              <td>{id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

describe("useRevealSelected", () => {
  beforeEach(() => vi.mocked(revealRow).mockClear());

  it("reveals the selected row in its own scroller, below the inset, when the selection moves", () => {
    const { rerender, getByTestId } = render(<List selectedId="a" />);
    const box = getByTestId("box");
    expect(revealRow).toHaveBeenLastCalledWith(box, box.querySelector("tr[data-id='a']"), 40);
    rerender(<List selectedId="b" />);
    expect(revealRow).toHaveBeenLastCalledWith(box, box.querySelector("tr[data-id='b']"), 40);
  });

  it("observes a scroller that appears after mount (an empty list that fills), and reveals on its resize", () => {
    const observed: Element[] = [];
    let fire = () => {};
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        fire = cb;
      }
      observe(el: Element) {
        observed.push(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const { rerender, getByTestId } = render(<List selectedId="a" empty />);
      expect(observed).toEqual([]);
      rerender(<List selectedId="a" />);
      const box = getByTestId("box");
      expect(observed).toEqual([box]);
      vi.mocked(revealRow).mockClear();
      fire();
      expect(revealRow).toHaveBeenCalledWith(box, box.querySelector("tr[data-id='a']"), 40);
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });

  it("reveals nothing with no selection", () => {
    render(<List />);
    expect(revealRow).not.toHaveBeenCalled();
  });
});

describe("MaskedSecret fit", () => {
  it("marks the secret as shrinkable only when asked", () => {
    const { container, rerender } = render(<MaskedSecret secret="Winter2024!" label="secret" />);
    expect(container.firstElementChild).not.toHaveClass("masked-secret--fit");
    rerender(<MaskedSecret fit secret="Winter2024!" label="secret" />);
    expect(container.firstElementChild).toHaveClass("masked-secret", "masked-secret--copy", "masked-secret--fit");
  });
});
