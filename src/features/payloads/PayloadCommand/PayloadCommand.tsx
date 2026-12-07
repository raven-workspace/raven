import { useState } from "react";
import { Button, CommandBlock, type CommandBlockProps } from "../../../ui/index";
import { isEncoded } from "../../../engines/payloads/encoded";
import "./PayloadCommand.scss";

/**
 * A payload's command block. An encoded payload is shortened (design spec §5.5, Long payloads): 4 lines with a fade,
 * then "Base64 shortened here: Copy takes all N characters." and a "Show all" that opens it in place. Copy, ⌘C and Send
 * still take the whole text. A readable command wraps whole, as CommandBlock does.
 */
export function PayloadCommand(props: CommandBlockProps) {
  const [all, setAll] = useState(false);
  const long = isEncoded(props.text);
  if (!long) return <CommandBlock {...props} />;
  return (
    <div className="payload-command">
      <CommandBlock {...props} clamped={!all} />
      {!all && (
        <div className="payload-command__more">
          <span>Base64 shortened here: Copy takes all {props.text.length.toLocaleString("en-US")} characters.</span>
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>Show all</Button>
        </div>
      )}
    </div>
  );
}
