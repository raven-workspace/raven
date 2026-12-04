import { useId } from "react";
import type { PayloadPart } from "../../../engines/payloads/types";
import { cx } from "../../../lib/cx";
import { labelClass } from "../../../ui/index";
import "./PayloadParts.scss";

/**
 * The Workbench's right column, design spec §5.5: "What each part does" for the payload in focus, under a sticky
 * section-label (with the payload's name under it when `name` is given), then "Inside the base64 script" 24 below
 * for the parts decoded from an encoded blob.
 */
export function PayloadParts({ parts, name }: { parts: PayloadPart[]; name?: string | null }) {
  const plain = parts.filter((p) => !p.decoded);
  const decoded = parts.filter((p) => p.decoded);
  return (
    <>
      <PartsSection title="What each part does" name={name} parts={plain} />
      {decoded.length > 0 && <PartsSection title="Inside the base64 script" parts={decoded} next />}
    </>
  );
}

function PartsSection({ title, name, parts, next }: { title: string; name?: string | null; parts: PayloadPart[]; next?: boolean }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cx("payload-parts", next && "payload-parts--next")}>
      <div className="payload-parts__head">
        <h2 id={id} className={labelClass}>{title}</h2>
        {name && <p className="payload-parts__for">{name}</p>}
      </div>
      {parts.length > 0 && (
        <dl className="payload-parts__list">
          {parts.map((p) => (
            <div key={p.token} className="payload-parts__item">
              <dt className="payload-parts__token">{p.token}</dt>
              <dd className="payload-parts__explain">{p.explain}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
