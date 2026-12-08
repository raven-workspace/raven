import { CaretDown } from "@phosphor-icons/react";
import { useMemo, type Ref } from "react";
import { cx } from "../../../lib/cx";
import { useToolkit } from "../../../engines/library/store";
import { TokenInput } from "../../palette/TokenInput/TokenInput";
import type { Suggestion } from "../../palette/suggest";
import "./FilePicker.scss";

/** Tokens that name a file to transfer: they get the Toolkit picker. */
export const isFileToken = (name: string): boolean => {
  const t = name.toUpperCase().replace(/-/g, "_");
  return t === "FILE" || t === "SCRIPT" || t.endsWith("_FILE");
};

/**
 * The Toolkit file picker: files for the target OS (all when unknown), staged first, each with its purpose. Free text
 * is allowed; a file the Toolkit lists as not staged shows where to get it. `caret` draws a CaretDown at the input's
 * right, as Transfer's File field does (design spec §5.5); Arsenal's fill bar and the checklist's file chip go without.
 */
export function FilePicker({ name, os, value, onChange, className, placeholder, autoValue, caret, ref }: {
  name: string; os?: "windows" | "linux" | null; value: string; onChange: (value: string) => void;
  className?: string; placeholder?: string; autoValue?: boolean; caret?: boolean; ref?: Ref<HTMLInputElement>;
}) {
  const { toolkit } = useToolkit();
  const files = useMemo(
    () => toolkit.filter((f) => !os || f.os === os).sort((a, b) => Number(b.staged) - Number(a.staged)),
    [toolkit, os],
  );
  const suggestions: Suggestion[] = files.map((f) => ({ value: f.file, hint: f.staged ? f.purpose : `${f.purpose}, not staged` }));
  const picked = files.find((f) => f.file === value.trim());
  return (
    <span className="file-picker">
      <span className={cx("file-picker__field", caret && "file-picker__field--caret")}>
        <TokenInput name={name} className={className} placeholder={placeholder} autoValue={autoValue} value={value} suggestions={suggestions} onChange={onChange} ref={ref} />
        {caret && <CaretDown size={16} aria-hidden className="file-picker__caret" />}
      </span>
      {picked && !picked.staged && (
        <span role="note" className="file-picker__note">
          not staged on Kali; get it from: {picked.where || "unknown"}
          {picked.note ? ` ${picked.note}` : ""}
        </span>
      )}
    </span>
  );
}
