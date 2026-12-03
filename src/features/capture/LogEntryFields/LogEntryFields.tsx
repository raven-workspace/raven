import { KeyIcon } from "@phosphor-icons/react";
import { SHORTCUTS } from "../../../lib/shortcuts";
import { Button, Field, fieldLabelClass, HostsCombobox, Input, Kbd, Select, Textarea, Toggle } from "../../../ui/index";
import { HostsLoadError } from "../../arsenal/HostChip/HostChip";
import { HostChips } from "../HostChips/HostChips";
import { KindFields } from "../KindFields/KindFields";
import { PasteArea } from "../PasteArea/PasteArea";
import type { LogEntryFormState } from "../useLogEntryForm";
import "./LogEntryFields.scss";

/**
 * The log entry's fields, in order: Title; a screenshot's caption and file name or a flag's local/proof; the linked
 * hosts with their services or credentials line; Ran on; Observations. A fragment, so the sheet's body and the tab's
 * right column space them with their own gaps. The tab links hosts with the Hosts multiselect combobox (design §2.5),
 * labelled as its column labels every field; the sheet keeps the host chips.
 */
export function LogEntryFields({ form, hostsCombobox = false }: { form: LogEntryFormState; hostsCombobox?: boolean }) {
  const { input, resolved, hosts, hostsQ, set, enterSaves, captionRef, ranOnOptions } = form;
  const linked = resolved.edits.hostIds;
  const onLinked = (hostIds: string[]) => set({ hostIds });
  const loadError = hostsQ.isError ? { retry: () => void hostsQ.refetch() } : null;
  const chips = <HostChips hosts={hosts} linked={linked} onLinked={onLinked} loadError={loadError} />;
  return (
    <>
      <Field label="Title">
        <Input
          value={resolved.titleInput}
          placeholder={resolved.autoTitle}
          onChange={(e) => set({ title: e.target.value, titleEdited: true })}
          onKeyDown={enterSaves}
        />
      </Field>

      <KindFields
        content={resolved.edits.content}
        caption={input.caption}
        onCaption={(caption) => set({ caption })}
        flagKind={resolved.flagKind}
        onFlagKind={(flagKind) => set({ flagKind })}
        onKeyDown={enterSaves}
        captionRef={captionRef}
      />

      {!hostsCombobox ? (
        chips
      ) : loadError ? (
        <div className="log-entry-fields__hosts">
          {/* The load error is already named "Hosts" (its group), so the visible label is not read twice. */}
          <span className={fieldLabelClass} aria-hidden>
            Hosts
          </span>
          <HostsLoadError error={loadError} />
        </div>
      ) : (
        <HostsCombobox hosts={hosts} linked={linked} onLinked={onLinked} />
      )}
      {resolved.servicesLine && <p className="log-entry-fields__services">{resolved.servicesLine}</p>}
      {resolved.credentialsLine && (
        // The only cue that saving writes credential rows: foreground text with a key, unlike the services line.
        <p className="log-entry-fields__credentials">
          <KeyIcon size={16} weight="regular" aria-hidden className="log-entry-fields__key" />
          <span className="log-entry-fields__credentials-text">{resolved.credentialsLine}</span>
        </p>
      )}
      <Field label="Ran on">
        <Select
          value={resolved.edits.ranOn}
          onValueChange={(ranOn) => set({ ranOn })}
          placeholder="Machine"
          options={ranOnOptions.map((v) => ({ value: v, label: v }))}
          className="log-entry-fields__ran-on"
        />
      </Field>

      <Field label="Observations">
        <Textarea
          rows={2}
          value={input.observations}
          placeholder="Tentative notes, not proven facts"
          onChange={(e) => set({ observations: e.target.value })}
          onKeyDown={enterSaves}
        />
      </Field>
    </>
  );
}

/** The toggles that apply: "Returned nothing" for a command, "Add as credentials" when a note holds them, "Private". */
export function LogEntryToggles({ form }: { form: LogEntryFormState }) {
  const { input, resolved, kind, set } = form;
  return (
    <>
      {kind === "command" && (
        <Toggle on={input.returnedNothing} keys={SHORTCUTS.logEntryReturnedNothing} onChange={() => set({ returnedNothing: !input.returnedNothing })}>
          Returned nothing
        </Toggle>
      )}
      {resolved.credentials.length > 0 && (
        <Toggle on={!input.asNote} keys={SHORTCUTS.logEntryAsNote} onChange={() => set({ asNote: !input.asNote })}>
          Add as {resolved.credentials.length === 1 ? "credential" : "credentials"}
        </Toggle>
      )}
      <Toggle on={input.private} keys={SHORTCUTS.logEntryPrivate} onChange={() => set({ private: !input.private })}>
        Private
      </Toggle>
    </>
  );
}

/**
 * The paste area wired to the form. The tab fills its column with it (`fill`) and takes a dropped image (`takesDrop`);
 * the sheet does neither.
 */
export function LogEntryPaste({ form, fill = false, takesDrop = false }: { form: LogEntryFormState; fill?: boolean; takesDrop?: boolean }) {
  const { input, kind, set } = form;
  return (
    <PasteArea
      fill={fill}
      kind={kind}
      text={input.text}
      image={input.image}
      bindRef={form.bindPaste}
      onText={(text) => set({ text })}
      onPaste={form.onPaste}
      onDragOver={takesDrop ? form.onDragOver : undefined}
      onDrop={takesDrop ? form.onDrop : undefined}
      onKeyDown={kind === "note" ? form.noteEnter : form.enterSaves}
      onRemoveImage={form.removeImage}
    />
  );
}

/** The save error line, empty until a save fails; it truncates in the flexible track both layouts give it. */
export function LogEntryError({ form }: { form: LogEntryFormState }) {
  return (
    <p role="alert" className="log-entry-fields__error">
      {form.error}
    </p>
  );
}

/** Save (⌘↵), off until the entry can be saved and while it saves. */
export function LogEntrySave({ form, size }: { form: LogEntryFormState; size?: "sm" }) {
  return (
    <Button size={size} variant="primary" onClick={() => void form.save()} disabled={!form.resolved.canSave || form.saving}>
      Save <Kbd variant="inline" aria-hidden>↵</Kbd>
    </Button>
  );
}
