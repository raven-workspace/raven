import { credLabel } from "../../../engines/credentials/labels";
import type { Credential } from "../../../types/credentials";
import { Select, fieldLabelClass } from "../../../ui/index";
import { ChipPicker } from "../../arsenal/ChipPicker/ChipPicker";
import "./CredentialPicker.scss";

const NONE = "none";

/** "None", then each credential by its label; two that share a label (same user, different secret) are numbered. */
function credentialOptions(credentials: Credential[]): { value: string; label: string }[] {
  const seen = new Map<string, number>();
  const total = new Map<string, number>();
  for (const c of credentials) total.set(credLabel(c), (total.get(credLabel(c)) ?? 0) + 1);
  return [
    { value: NONE, label: "None" },
    ...credentials.map((c) => {
      const base = credLabel(c);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { value: c.id, label: (total.get(base) ?? 0) > 1 ? `${base} (#${n})` : base };
    }),
  ];
}

/**
 * "Commands use  None ▾" as a context picker (`PickerTrigger`), for a bar like the Fills row (design spec §5.6, Bar):
 * the same list as `CredentialPicker`, "None" first.
 */
export function CommandsUsePicker({ credentials, value, onChange }: { credentials: Credential[]; value: Credential | null; onChange: (credId: string | null) => void }) {
  const options = credentialOptions(credentials);
  const shown = options.find((o) => o.value === (value?.id ?? NONE))?.label ?? "None";
  return (
    <ChipPicker
      options={options.map((o) => ({ id: o.value === NONE ? null : o.value, name: o.label }))}
      value={value?.id ?? null}
      onPick={onChange}
      label={`Commands use: ${shown}`}
      listLabel="Commands use"
      title={`Commands use ${shown}: fill USER, PASS and HASH with another credential`}
      align="start"
      prefix="Commands use"
      shown={shown}
    />
  );
}

/** "Commands use:" above a full-width <credential> ▾: which credential fills USER, PASS and HASH. */
export function CredentialPicker({ credentials, value, onChange }: { credentials: Credential[]; value: Credential | null; onChange: (credId: string | null) => void }) {
  const options = credentialOptions(credentials);
  const selected = options.find((o) => o.value === (value?.id ?? NONE));
  return (
    // Label on its own line, the picker full width below: a long DOMAIN\user (hash) never wraps the label.
    <div className="credential-picker">
      <span className={fieldLabelClass}>Commands use:</span>
      <Select
        aria-label="Commands use"
        className="credential-picker__select"
        {...(selected ? { title: selected.label } : {})}
        options={options}
        value={value?.id ?? NONE}
        onValueChange={(v) => onChange(v === NONE ? null : v)}
      />
    </div>
  );
}
