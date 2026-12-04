import { useId, useState } from "react";
import type { PayloadPart } from "../../../engines/payloads/types";
import { cx } from "../../../lib/cx";
import { Disclosure, labelClass } from "../../../ui/index";
import "./PayloadParts.scss";

/**
 * What each part does, then "Inside the base64 script" for the parts decoded from an encoded blob. Three layouts:
 * - `column`, the Workbench's right column (design spec §5.5): a sticky section-label (the payload's `name` under it
 *   when given) over the parts, token in code over its explanation, the decoded list 24 below.
 * - `inline`, under the payload where there is no column (the engagement shell): a label over token and explanation side
 *   by side; nothing for an empty list.
 * - `folded`, under each SQL step in the drawer: the same lists, each behind a closed disclosure.
 */
export function PayloadParts({ parts, name, layout = "column" }: { parts: PayloadPart[]; name?: string | null; layout?: "column" | "inline" | "folded" }) {
  const plain = parts.filter((p) => !p.decoded);
  const decoded = parts.filter((p) => p.decoded);
  if (layout !== "column") {
    return (
      <>
        <PartsSection layout={layout} title="What each part does" parts={plain} />
        <PartsSection layout={layout} title="Inside the base64 script" parts={decoded} />
      </>
    );
  }
  return (
    <>
      <PartsSection layout={layout} title="What each part does" name={name} parts={plain} />
      {decoded.length > 0 && <PartsSection layout={layout} title="Inside the base64 script" parts={decoded} next />}
    </>
  );
}

function PartsSection({ layout, title, name, parts, next }: {
  layout: "column" | "inline" | "folded"; title: string; name?: string | null | undefined; parts: PayloadPart[]; next?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (layout !== "column" && parts.length === 0) return null;
  const list = parts.length > 0 && (
    <dl className="payload-parts__list">
      {parts.map((p) => (
        <div key={p.token} className="payload-parts__item">
          <dt className="payload-parts__token">{p.token}</dt>
          <dd className="payload-parts__explain">{p.explain}</dd>
        </div>
      ))}
    </dl>
  );
  if (layout === "folded") {
    return (
      <Disclosure label={title} open={open} onOpenChange={setOpen}>
        <div className="payload-parts payload-parts--folded">{list}</div>
      </Disclosure>
    );
  }
  return (
    <section aria-labelledby={id} className={cx("payload-parts", `payload-parts--${layout}`, next && "payload-parts--next")}>
      {layout === "inline" ? (
        <h3 id={id} className={labelClass}>{title}</h3>
      ) : (
        <div className="payload-parts__head">
          <h2 id={id} className={labelClass}>{title}</h2>
          {name && <p className="payload-parts__for">{name}</p>}
        </div>
      )}
      {list}
    </section>
  );
}
