import { useRef } from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MaskedSecret } from "../features/credentials/MaskedSecret/MaskedSecret";
import { useRevealSelected } from "../features/credentials/useRevealSelected";
import { revealRow } from "../lib/revealRow";

vi.mock("../lib/revealRow", () => ({ revealRow: vi.fn() }));

function List({ selectedId }: { selectedId?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useRevealSelected(() => box.current, selectedId, () => 40);
  return (
    <div ref={box} data-testid="box">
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
