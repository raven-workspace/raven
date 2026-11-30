import { ArrowFatUpIcon } from "@phosphor-icons/react";
import { Fragment } from "react";
import { keyLabel, type Keys, type KeyScope } from "../lib/shortcuts";
import "./KeyText.scss";

/**
 * A key label as a key hint shows it. Shift is drawn as Phosphor's ArrowFatUp, never the ⇧ character (owner override of
 * design spec §3, RAV-184); a screen reader still gets ⇧, which it says as "shift". Labels without Shift are plain text.
 * Text that can't hold an icon (a native `title`, an `aria-label`, a notice built as a string) keeps the ⇧ character.
 */
export function KeyText({ keys, scope }: { keys: Keys; scope?: KeyScope }) {
  const parts = keyLabel(keys, undefined, scope).split("⇧");
  if (parts.length === 1) return <>{parts[0]}</>;
  return (
    <span className="key-text">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              <ArrowFatUpIcon aria-hidden="true" className="key-text__shift" />
              <span className="key-text__spoken">⇧</span>
            </>
          )}
          {part}
        </Fragment>
      ))}
    </span>
  );
}
