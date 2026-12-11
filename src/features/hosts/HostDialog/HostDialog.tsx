import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import type { Host, HostAccess, HostInput, HostOs } from "../../../types/host";
import { Button, Dialog, Field, Input, SegmentedControl, Select, Switch } from "../../../ui/index";
import { useHostMutations } from "../queries";
import { useEngagement } from "../../engagements/queries";
import { useServices } from "../../services/queries";
import { kerberosAndLdapOpen } from "../../../engines/checklist/facts";
import { ConfirmDelete } from "../../checklist/ConfirmDelete/ConfirmDelete";
import { RavenError } from "../../../types/errors";
import { OS_LABELS } from "../columns";
import { useHostSegment } from "../../network/queries";
import { SEGMENT_SHORT } from "../../../engines/network/segments";
import { SEGMENTS, type Segment } from "../../../types/network";
import "./HostDialog.scss";

/** What a host delete takes with it (FK cascades) and what stays. */
const HOST_DELETE_DETAIL =
  "Its services, checklist items, credential test results, access grants on it, finding links, field notes, " +
  "ruled-out items, tunnels through it and hops to or from it go with it; " +
  "log entries, credentials and findings stay but lose this host.";

const OS_OPTIONS = [
  { value: "unknown", label: "Unknown" },
  ...(Object.keys(OS_LABELS) as HostOs[]).map((value) => ({ value, label: OS_LABELS[value] })),
];
type AdChoice = "auto" | "on" | "off";
const AD_CHOICES: { value: AdChoice; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];
const AD_VALUE: Record<AdChoice, boolean | null> = { auto: null, on: true, off: false };

/**
 * What Automatic means for this host (design §6.4): the rule for a new host, else what its ports make it. Null while
 * the ports aren't known yet, so the note never states a verdict it can't back.
 */
function adAutoNote(isNew: boolean, dcPortsOpen: boolean | null): string | null {
  if (isNew) return "Automatic turns it on when 88 and 389 are open, as on a domain controller";
  if (dcPortsOpen === null) return null;
  return dcPortsOpen ? "Automatic: on, domain controller ports open" : "Automatic: off, no domain controller ports open";
}

type SegmentChoice = Segment | "subnet";
/** A host's own segment (design §5.2): Follow subnet clears it, so the host sits with its subnet again. */
const SEGMENT_CHOICES: { value: SegmentChoice; label: string }[] = [
  { value: "subnet", label: "Follow subnet" },
  ...SEGMENTS.map((value) => ({ value, label: SEGMENT_SHORT[value] })),
];

const ACCESS_OPTIONS = [
  { value: "none", label: "None" },
  { value: "user", label: "User" },
  { value: "root", label: "Root" },
];

export interface HostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  engagementId: string;
  /** Edit this host; create when absent. */
  host?: Host;
}

export function HostDialog({ open, onOpenChange, engagementId, host }: HostDialogProps) {
  // Mounted only while open, so every open starts from a fresh draft.
  if (!open) return null;
  return <HostForm engagementId={engagementId} host={host} onClose={() => onOpenChange(false)} />;
}

function HostForm({ engagementId, host, onClose }: { engagementId: string; host?: Host; onClose: () => void }) {
  const formId = useId();
  const { create, update } = useHostMutations(engagementId);
  const hostSegment = useHostSegment().set;
  const [name, setName] = useState(host?.name ?? "");
  const [ip, setIp] = useState(host?.ip ?? "");
  const [os, setOs] = useState(host?.os ?? "unknown");
  const [access, setAccess] = useState<HostAccess>(host?.access ?? "none");
  const [dualHomed, setDualHomed] = useState(host?.dualHomed ?? false);
  const engagement = useEngagement(engagementId);
  const examSim = engagement.data?.kind === "exam-sim";
  const [adChoice, setAdChoice] = useState<AdChoice>(host?.adSet == null ? "auto" : host.adSet ? "on" : "off");
  // With no stored choice the effective value is the ports' verdict; a stored one hides it, so read the services.
  const services = useServices(host?.id ?? "", examSim && host?.adSet != null);
  const dcPortsOpen =
    host?.adSet == null ? (host?.adSetEffective ?? false) : services.isSuccess ? kerberosAndLdapOpen(services.data) : null;
  const [segment, setSegment] = useState<SegmentChoice>(host?.segment ?? "subnet");
  const segmentLabelId = useId();
  const adLabelId = useId();
  const adNoteId = useId();
  const [errors, setErrors] = useState<Partial<Record<"name" | "ip" | "form", string>>>({});
  const [deleting, setDeleting] = useState(false);
  const pending = create.isPending || update.isPending || hostSegment.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (name.trim() === "") {
      setErrors({ name: "Give it a name" });
      return;
    }
    setErrors({});
    const input: HostInput = {
      name: name.trim(),
      ip: ip.trim() === "" ? null : ip.trim(),
      os: os === "unknown" ? null : (os as HostOs),
      access,
      dualHomed,
      // Only exam sims have the AD set; elsewhere the stored value stays untouched.
      ...(examSim ? { adSet: AD_VALUE[adChoice] } : {}),
    };
    const onError = (err: Error) => {
      const field = RavenError.from(err).field;
      setErrors(field === "name" || field === "ip" ? { [field]: err.message } : { form: err.message });
    };
    if (!host) {
      create.mutate(input, { onSuccess: onClose, onError });
      return;
    }
    const next = segment === "subnet" ? null : segment;
    // The segment is its own command (it also ends a dismissed suggestion), so it's sent only when it changed.
    const saveSegment = () =>
      next === (host.segment ?? null) ? onClose() : hostSegment.mutate({ hostId: host.id, segment: next }, { onSuccess: onClose, onError });
    update.mutate({ id: host.id, input }, { onSuccess: saveSegment, onError });
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={host ? "Edit host" : "Add host"}
      footer={
        <>
          {host && (
            <Button variant="quiet-danger" className="host-dialog__delete" onClick={() => setDeleting(true)}>
              Delete host
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            {host ? "Save" : "Add host"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="host-dialog">
        <Field label="Name" error={errors.name}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="dc01" />
        </Field>
        <Field label="IP" error={errors.ip}>
          <Input mono value={ip} onChange={(e) => setIp(e.target.value)} placeholder="10.10.10.5" />
        </Field>
        <div className="host-dialog__pair">
          <Field label="OS">
            <Select options={OS_OPTIONS} value={os} onValueChange={setOs} />
          </Field>
          <Field label="Access">
            <Select options={ACCESS_OPTIONS} value={access} onValueChange={(v) => setAccess(v as HostAccess)} />
          </Field>
        </div>
        <Switch
          on={dualHomed}
          onChange={setDualHomed}
          label="Dual-homed"
          note="Reaches another network. Network marks it as needing a tunnel until you add one."
          className="host-dialog__dual-homed"
        />
        {host && (
          <div className="host-dialog__segment">
            <span id={segmentLabelId} className="host-dialog__choice-label">
              Segment
            </span>
            <SegmentedControl options={SEGMENT_CHOICES} value={segment} onChange={setSegment} aria-labelledby={segmentLabelId} />
          </div>
        )}
        {examSim && (
          <div className="host-dialog__ad-set">
            <span id={adLabelId} className="host-dialog__choice-label">
              Part of the AD set
            </span>
            <div className="host-dialog__ad-row">
              <SegmentedControl
                options={AD_CHOICES}
                value={adChoice}
                onChange={setAdChoice}
                aria-labelledby={adLabelId}
                aria-describedby={adNoteId}
              />
              <span id={adNoteId} className="host-dialog__ad-auto">
                {adAutoNote(!host, dcPortsOpen)}
              </span>
            </div>
          </div>
        )}
        {errors.form && <p className="host-dialog__error">{errors.form}</p>}
      </form>
      {host && deleting && <DeleteHostDialog host={host} onClose={() => setDeleting(false)} />}
    </Dialog>
  );
}

function DeleteHostDialog({ host, onClose }: { host: Host; onClose: () => void }) {
  const navigate = useNavigate();
  const { remove } = useHostMutations(host.engagementId);
  return (
    <ConfirmDelete
      title={`Delete ${host.name}?`}
      detail={HOST_DELETE_DETAIL}
      error={remove.error?.message}
      pending={remove.isPending}
      label="Delete host"
      onCancel={onClose}
      onConfirm={() => remove.mutate(host.id, { onSuccess: () => void navigate(`/e/${host.engagementId}`) })}
    />
  );
}
