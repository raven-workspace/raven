import { FilePicker, isFileToken } from "../../generators/FilePicker/FilePicker";
import { tokenSuggestions, type SuggestContext } from "../../palette/suggest";
import { TokenInput } from "../../palette/TokenInput/TokenInput";
import { labelClass } from "../../../ui/index";
import { cx } from "../../../lib/cx";
import "./FillBar.scss";

/**
 * The fill fields of a command or card, in the order its templates first use them (editing never reorders). An
 * unfilled field is amber; an auto-filled one shows its value as text, and typing over it overrides it (clearing
 * falls back to the auto value). Credential secrets are never fields: the credential chip fills them.
 *
 * `panel` (a card, design spec §5.4): the fields sit in a panel under the section label "Fill values", each token over
 * its input, and an unfilled field says how many commands need it (`uses`).
 */
export function FillBar({ tokens: all, hasCred = false, auto, overrides, onOverrides, suggest, os, fieldRef, panel = false, uses = {} }: {
  tokens: string[];
  /** A credential is picked: USER and DOMAIN are not fields while it supplies them (an ownerless one supplies no USER). */
  hasCred?: boolean;
  auto: Record<string, { text: string; unresolved: boolean; dcByName?: boolean }>;
  overrides: Record<string, string>; onOverrides: (next: Record<string, string>) => void;
  suggest: SuggestContext; os: "linux" | "windows" | null;
  fieldRef?: (token: string, el: HTMLInputElement | null) => void;
  panel?: boolean;
  /** How many of the commands shown use each token: an unfilled field's placeholder in a panel. */
  uses?: Record<string, number>;
}) {
  const tokens = hasCred ? all.filter((t) => !((t === "USER" || t === "DOMAIN") && auto[t] && !auto[t].unresolved)) : all;
  if (tokens.length === 0) return null;
  const fields = tokens.map((t) => {
    const a = auto[t] ?? { text: "", unresolved: true };
    const typed = overrides[t] ?? "";
    const unfilled = a.unresolved && !typed;
    const set = (v: string) => {
      if (v) onOverrides({ ...overrides, [t]: v });
      else {
        const rest = { ...overrides };
        delete rest[t];
        onOverrides(rest);
      }
    };
    const n = uses[t] ?? 0;
    const shared = {
      name: t,
      value: typed || a.text,
      onChange: set,
      className: cx("fill-bar__input", unfilled ? "fill-bar__input--unfilled" : typed ? "fill-bar__input--typed" : "fill-bar__input--auto"),
      autoValue: !typed && !a.unresolved,
      ...(panel && unfilled && n > 0 ? { placeholder: `needed by ${n} command${n === 1 ? "" : "s"}` } : {}),
      ref: fieldRef ? (el: HTMLInputElement | null) => fieldRef(t, el) : undefined,
    };
    return (
      <label
        key={t}
        {...(t === "DC_IP" && a.dcByName && !typed ? { title: "DC (by name): no Kerberos/LDAP seen, picked by its host name" } : {})}
        className={cx("fill-bar__field", unfilled && "fill-bar__field--unfilled")}
      >
        <span className="fill-bar__token">
          {t}
          {t === "DC_IP" && a.dcByName && !typed && <span className="fill-bar__by-name">(by name)</span>}
        </span>
        {isFileToken(t) ? (
          <FilePicker {...shared} os={os} />
        ) : (
          <TokenInput {...shared} suggestions={tokenSuggestions(t, suggest)} />
        )}
      </label>
    );
  });
  if (!panel) return <div className="fill-bar" aria-label="Fill values">{fields}</div>;
  return (
    <section className="fill-bar fill-bar--panel" aria-label="Fill values">
      <h3 className={cx(labelClass, "fill-bar__label")}>Fill values</h3>
      <div className="fill-bar__grid">{fields}</div>
    </section>
  );
}
