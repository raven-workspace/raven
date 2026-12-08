import { useLayoutEffect, useRef, useState } from "react";
import { Button, CommandBlock, type CommandBlockProps } from "../../../ui/index";
import { isEncoded } from "../../../engines/payloads/encoded";
import "./PayloadCommand.scss";

/**
 * A payload's command block. An encoded payload is held to 4 lines (design spec §5.5, Long payloads); when it runs past
 * them, measured as a line-clamped preview decides its "Show more" (VS Code, GitHub), its last 24px fade out and
 * "Base64 shortened here: Copy takes all N characters." with a "Show all" opens it in place. The measure is taken again
 * when the text or the width changes. Copy, ⌘C and Send still take the whole text. A readable command wraps whole.
 */
export function PayloadCommand(props: CommandBlockProps) {
  const [all, setAll] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const clamped = isEncoded(props.text) && !all;
  useLayoutEffect(() => {
    const text = clamped ? ref.current?.querySelector("pre") : null;
    if (!text) return setOverflows(false);
    const measure = () => setOverflows(text.scrollHeight > text.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [clamped, props.text]);
  return (
    <div ref={ref} className="payload-command">
      <CommandBlock {...props} clamped={clamped} faded={overflows} />
      {clamped && overflows && (
        <div className="payload-command__more">
          <span>Base64 shortened here: Copy takes all {props.text.length.toLocaleString("en-US")} characters.</span>
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>Show all</Button>
        </div>
      )}
    </div>
  );
}
