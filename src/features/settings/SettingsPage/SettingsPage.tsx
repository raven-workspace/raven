import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../../lib/api";
import type { BackupInfo } from "../../../types/backup";
import type { Settings, SettingsPatch } from "../../../types/settings";
import { isValidOsid } from "../../../engines/report/meta";
import { shortcutLabel, SHORTCUTS } from "../../../lib/shortcuts";
import { Button, Chip, Dialog, EmptyState, Field, Input, Panel, SETTINGS_COLUMN, Switch, Textarea, fieldLabelClass, queryState, type InputProps } from "../../../ui/index";
import { setClearTerminalOnLock } from "../../capture/terminalCapture";
import { useEngagement } from "../../engagements/queries";
import { useEngagementToggle } from "../../engagements/useEngagementToggle";
import { AboutSection } from "../AboutSection/AboutSection";
import { FieldManualSection } from "../FieldManualSection/FieldManualSection";
import { DISK_ENCRYPTION, settingsKey, useDiskEncryption, useSettings } from "../queries";
import { sectionPanelId } from "../settingsOverlay";
import { RavenError } from "../../../types/errors";
import "./SettingsPage.scss";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** An input with, when `unit` is set, the unit 8 to its right in meta (§6.2's "minutes"). Field's id and
 *  descriptions go to the input. */
function UnitInput({ unit, ...rest }: InputProps & { unit?: string | undefined }) {
  if (!unit) return <Input {...rest} />;
  return (
    <span className="settings-page__unit">
      <Input {...rest} />
      <span className="settings-page__unit-text">{unit}</span>
    </span>
  );
}

function NumberSetting({
  label,
  value,
  min,
  max,
  hint,
  unit,
  error,
  className,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  hint?: string;
  /** Shown after the input; the field then takes the unit row's width, not a fixed one. */
  unit?: string;
  error?: string | undefined;
  /** Replaces the fixed width a unitless field takes, for a field whose row sets its width. */
  className?: string;
  onSave: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  return (
    <Field label={label} hint={hint} error={error} className={className ?? (unit ? undefined : "settings-page__number")}>
      <UnitInput
        unit={unit}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        mono
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Number(text);
          if (!Number.isInteger(n) || n < min || n > max) setText(String(value));
          else if (n !== value) onSave(n);
        }}
      />
    </Field>
  );
}

function TextSetting({
  label,
  value,
  placeholder,
  hint,
  error,
  className,
  onSave,
}: {
  label: string;
  value: string;
  placeholder: string;
  hint?: string;
  error?: string | undefined;
  className?: string;
  onSave: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      <Input
        mono
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const v = text.trim();
          if (v !== value) onSave(v);
        }}
      />
    </Field>
  );
}

/**
 * FileVault on macOS, dm-crypt on Linux: the engagement folder is outside the vault, so only the disk protects it
 * (§6.2). The label with its state chip 12 to the right, then the note that says why the row is there, always, and when
 * the disk is off or unknown, the warning.
 */
function DiskEncryptionSetting() {
  const state = useDiskEncryption();
  const shown = state ? DISK_ENCRYPTION[state] : null;
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="settings-page__disk">
      <div className="settings-page__disk-row">
        <span id={labelId} className={fieldLabelClass}>
          Disk encryption
        </span>
        <Chip variant={state === null ? "default" : state === "on" ? "accent" : "warn"}>{shown?.chip ?? "Checking…"}</Chip>
      </div>
      <p className="settings-page__note settings-page__note--balance">
        Engagement folders sit outside the vault, unencrypted. Only <span className="settings-page__nowrap">full-disk</span>{" "}
        encryption protects the files your tools write there.
      </p>
      {shown?.warning && <p className="settings-page__warning">{shown.warning}</p>}
    </div>
  );
}

/**
 * Clear terminal history on lock (§6.2, RAV-83): the open engagement's own setting, and its only home. On, every lock
 * also wipes that engagement's sessions' scrollback, as Lock and clear does for all of them. Shown once the engagement
 * has loaded.
 */
function ClearOnLockSetting({ engagementId }: { engagementId: string }) {
  const name = useEngagement(engagementId).data?.name;
  const clearOnLock = useEngagementToggle(engagementId, "clearTerminalOnLock", setClearTerminalOnLock);
  if (name === undefined || clearOnLock.on === null) return null;
  return (
    <Switch
      on={clearOnLock.on}
      onChange={clearOnLock.toggle}
      label="Clear terminal history on lock"
      note={`For ${name}, the open engagement. Lock and clear (${shortcutLabel(SHORTCUTS.lockAndClear)}) does it once, for every engagement.`}
    />
  );
}

/** The NVD API key: write-only. The stored key is never shown; the panel's head chip says whether one is set. */
function NvdKeySetting({
  set,
  error,
  pending,
  onSave,
}: {
  set: boolean;
  error?: string | undefined;
  pending: boolean;
  onSave: (key: string, done: () => void) => void;
}) {
  const [text, setText] = useState("");
  const save = () => {
    const v = text.trim();
    if (v !== "") onSave(v, () => setText(""));
  };
  return (
    <div className="settings-page__key">
      <div className="settings-page__key-row">
        <Field label="NVD API key" error={error}>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            mono
            value={text}
            placeholder={set ? "Paste a new key to replace it" : "Paste your key"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              }
            }}
          />
        </Field>
        <Button disabled={pending || text.trim() === ""} onClick={save}>
          Save key
        </Button>
        <Button disabled={pending || !set} onClick={() => onSave("", () => setText(""))}>
          Clear key
        </Button>
      </div>
      <p className="settings-page__note">
        Looks up CVEs you add to findings. Only the CVE ID and this key are sent, to NIST NVD. Without a key, use the CVSS
        builder.
      </p>
    </div>
  );
}

/** Defaults copied into each new report's cover and methodology. Each field saves on blur. Local state is seeded once and never re-synced, so a refetch cannot discard typing in another field. */
function ReportDetails({
  settings,
  fieldError,
  onSave,
}: {
  settings: Settings;
  fieldError: { field: string; msg: string } | null;
  onSave: (patch: SettingsPatch) => void;
}) {
  const [name, setName] = useState(settings.reportName);
  const [email, setEmail] = useState(settings.reportEmail);
  const [osid, setOsid] = useState(settings.reportOsid);
  const [methodology, setMethodology] = useState(settings.reportMethodology);
  const [introduction, setIntroduction] = useState(settings.reportIntroduction);
  const err = (field: string) => (fieldError?.field === field ? fieldError.msg : undefined);
  const osidTrimmed = osid.trim();
  return (
    <div className="settings-page__body">
      <p className="settings-page__note">Raven copies these into each new report. Changing them here doesn't change reports you've already started.</p>
      <div className="settings-page__fields settings-page__fields--3">
        <Field label="Your name" error={err("reportName")}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() !== settings.reportName && onSave({ reportName: name.trim() })}
          />
        </Field>
        <Field label="Email" error={err("reportEmail")}>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => email.trim() !== settings.reportEmail && onSave({ reportEmail: email.trim() })}
          />
        </Field>
        <Field
          label="OSID"
          error={err("reportOsid") ?? (osidTrimmed !== "" && !isValidOsid(osidTrimmed) ? "OSIDs look like OS-12345" : undefined)}
        >
          <Input
            mono
            placeholder="OS-12345"
            value={osid}
            onChange={(e) => setOsid(e.target.value)}
            onBlur={() => osidTrimmed !== settings.reportOsid && onSave({ reportOsid: osidTrimmed })}
          />
        </Field>
      </div>
      <Field
        label="Default introduction, objective and requirements"
        hint="Report section 1. A line reading Introduction, Objective or Requirements starts that part."
        error={err("reportIntroduction")}
      >
        <Textarea
          rows={6}
          value={introduction}
          onChange={(e) => setIntroduction(e.target.value)}
          onBlur={() => introduction.trim() !== settings.reportIntroduction && onSave({ reportIntroduction: introduction.trim() })}
        />
      </Field>
      <Field label="Default methodology" error={err("reportMethodology")}>
        <Textarea
          rows={6}
          value={methodology}
          onChange={(e) => setMethodology(e.target.value)}
          onBlur={() => methodology.trim() !== settings.reportMethodology && onSave({ reportMethodology: methodology.trim() })}
        />
      </Field>
      <div className="settings-page__aside settings-page__aside--rule">
        <Button size="sm" disabled={(settings.reportGuidesHidden ?? []).length === 0} onClick={() => onSave({ reportGuidesHidden: [] })}>
          Show guide notes again
        </Button>
        <p className="settings-page__note">Brings back the guide markers you've hidden in the report editor.</p>
      </div>
    </div>
  );
}

/**
 * Settings' panels, in the order the overlay's section nav lists them (design §6.1). `engagementId` is the open
 * engagement's, for the settings that are its own; without one they're hidden. `onRestored` runs whenever the backend
 * ends up locked (after a restore, or a failed one).
 */
export function SettingsPanels({ engagementId, onRestored }: { engagementId?: string | undefined; onRestored: () => void }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const backups = useQuery({ queryKey: ["backups"], queryFn: api.backupsList });
  const [restoreTarget, setRestoreTarget] = useState<BackupInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; msg: string } | null>(null);

  const update = useMutation({
    mutationFn: (patch: SettingsPatch) => {
      setFieldError(null);
      return api.settingsUpdate(patch);
    },
    onSuccess: (s) => {
      qc.setQueryData(settingsKey, s);
      void qc.invalidateQueries({ queryKey: ["backups"] }); // retention may prune
    },
    onError: (e) => {
      const field = RavenError.from(e).field;
      if (field) setFieldError({ field, msg: e.message });
      else setError(e.message);
    },
  });
  const backupNow = useMutation({
    mutationFn: api.backupNow,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["backups"] }),
    onError: (e) => setError(e.message),
  });
  const restore = useMutation({
    mutationFn: (file: string) => api.backupRestore(file),
    onSuccess: () => {
      setRestoreTarget(null);
      onRestored();
    },
    onError: async (e) => {
      setRestoreTarget(null);
      // A restore can fail after the backend has already locked; never leave the UI unlocked then.
      const st = await api.vaultStatus().catch(() => null);
      if (st && !st.unlocked) onRestored();
      else setError(e.message);
    },
  });

  return (
    <>
      {error && <p role="alert" className="settings-page__error">{error}</p>}
      {queryState([settings], "settings")}
      {settings.data && (
        <Panel id={sectionPanelId("attacker")} title="Attacker">
          <div className="settings-page__body">
            <div className="settings-page__fields settings-page__fields--ip-port">
              <TextSetting
                key={`ip-${settings.data.attackerIp}`}
                label="Your IP (tun0)"
                value={settings.data.attackerIp}
                placeholder="10.10.14.9"
                error={fieldError?.field === "attackerIp" ? fieldError.msg : undefined}
                onSave={(v) => update.mutate({ attackerIp: v })}
              />
              <TextSetting
                key={`port-${settings.data.listenerPort}`}
                label="Listener port"
                value={settings.data.listenerPort}
                placeholder="4444"
                error={fieldError?.field === "listenerPort" ? fieldError.msg : undefined}
                onSave={(v) => update.mutate({ listenerPort: v })}
              />
              <p className="settings-page__note settings-page__note--balance">Filled into checklist commands as LHOST and LPORT</p>
            </div>
            <div className="settings-page__fields settings-page__fields--3">
              <TextSetting
                key={`ku-${settings.data.kaliUser}`}
                label="Kali user"
                value={settings.data.kaliUser}
                placeholder="kali"
                error={fieldError?.field === "kaliUser" ? fieldError.msg : undefined}
                onSave={(v) => update.mutate({ kaliUser: v })}
              />
              <TextSetting
                key={`wt-${settings.data.windowsToolsDir}`}
                label="Windows tools folder (on Kali)"
                value={settings.data.windowsToolsDir}
                placeholder="~/tools/windows"
                error={fieldError?.field === "windowsToolsDir" ? fieldError.msg : undefined}
                onSave={(v) => update.mutate({ windowsToolsDir: v })}
              />
              <TextSetting
                key={`lt-${settings.data.linuxToolsDir}`}
                label="Linux tools folder (on Kali)"
                value={settings.data.linuxToolsDir}
                placeholder="~/tools/linux"
                error={fieldError?.field === "linuxToolsDir" ? fieldError.msg : undefined}
                onSave={(v) => update.mutate({ linuxToolsDir: v })}
              />
            </div>
          </div>
        </Panel>
      )}
      {settings.data && (
        <Panel id={sectionPanelId("security")} title="Security">
          <div className="settings-page__rows">
            <NumberSetting
              key={settings.data.autoLockMinutes}
              label="Auto-lock after"
              hint="Raven locks when you have been away this long. 1 to 240."
              unit="minutes"
              value={settings.data.autoLockMinutes}
              min={1}
              max={240}
              error={fieldError?.field === "autoLockMinutes" ? fieldError.msg : undefined}
              onSave={(n) => update.mutate({ autoLockMinutes: n })}
            />
            <DiskEncryptionSetting />
            {engagementId && <ClearOnLockSetting engagementId={engagementId} />}
          </div>
        </Panel>
      )}
      <Panel
        id={sectionPanelId("backups")}
        title="Backups"
        actions={
          <Button
            size="sm"
            onClick={() => backupNow.mutate()}
            disabled={backupNow.isPending}
            aria-busy={backupNow.isPending}
          >
            {backupNow.isPending ? "Backing up…" : "Back up now"}
          </Button>
        }
      >
        <div className="settings-page__body">
          {settings.data && (
            <div className="settings-page__keep">
              <NumberSetting
                key={settings.data.backupRetention}
                label="Backups to keep"
                value={settings.data.backupRetention}
                min={1}
                max={200}
                className="settings-page__keep-field"
                error={fieldError?.field === "backupRetention" ? fieldError.msg : undefined}
                onSave={(n) => update.mutate({ backupRetention: n })}
              />
              <p className="settings-page__note">
                Raven backs up daily when you unlock, and before a migration or a restore. Past this many, the oldest go.
              </p>
            </div>
          )}
          {queryState([backups], "backups")}
          {backups.data && backups.data.length === 0 && (
            <EmptyState title="No backups yet" body="Raven backs up daily when you unlock. Use Back up now any time." />
          )}
          {backups.data && backups.data.length > 0 && (
            <ul className="settings-page__backups">
              {backups.data.map((b) => (
                <li key={b.file} className="settings-page__backup">
                  <span className="settings-page__when">{new Date(b.createdAt).toLocaleString()}</span>
                  <span className="settings-page__reason">
                    <Chip>{b.reason}</Chip>
                  </span>
                  <span className="settings-page__size">{formatBytes(b.sizeBytes)}</span>
                  <Button size="sm" onClick={() => setRestoreTarget(b)}>
                    Restore
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
      {settings.data && (
        <Panel
          id={sectionPanelId("cve")}
          title="CVE lookup"
          titleAside={<Chip variant={settings.data.nvdKeySet ? "accent" : "default"}>{settings.data.nvdKeySet ? "Key set" : "No key"}</Chip>}
        >
          <NvdKeySetting
            set={settings.data.nvdKeySet}
            pending={update.isPending}
            error={fieldError?.field === "nvdApiKey" ? fieldError.msg : undefined}
            onSave={(key, done) => update.mutate({ nvdApiKey: key }, { onSuccess: done })}
          />
        </Panel>
      )}
      {settings.data && (
        <Panel id={sectionPanelId("report")} title="Report details">
          <ReportDetails
            settings={settings.data}
            fieldError={fieldError}
            onSave={(patch) => update.mutate(patch)}
          />
        </Panel>
      )}
      <FieldManualSection />
      <AboutSection />
      <Dialog
        open={restoreTarget !== null}
        onOpenChange={(o) => !o && setRestoreTarget(null)}
        title="Restore backup"
        footer={
          <>
            <Button onClick={() => setRestoreTarget(null)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={restore.isPending}
              onClick={() => restoreTarget && restore.mutate(restoreTarget.file)}
            >
              Restore
            </Button>
          </>
        }
      >
        {restoreTarget && (
          <div className="settings-page__restore-target">
            <span className="settings-page__when">{new Date(restoreTarget.createdAt).toLocaleString()}</span>
            <Chip>{restoreTarget.reason}</Chip>
          </div>
        )}
        <p className="settings-page__restore-text">
          Restore this backup? Raven will save a backup of the current data first, then lock. Unlock with your password
          to continue.
        </p>
      </Dialog>
    </>
  );
}

/** Settings as a page (/settings), in the engagement shell. The workspace shell opens it over the window instead. */
export function SettingsPage({ onRestored }: { onRestored: () => void }) {
  return (
    <div data-testid="settings-root" className="raven-page settings-page" style={{ maxWidth: SETTINGS_COLUMN.max, paddingInline: SETTINGS_COLUMN.inset }}>
      <h1 className="settings-page__title">Settings</h1>
      <SettingsPanels onRestored={onRestored} />
    </div>
  );
}
