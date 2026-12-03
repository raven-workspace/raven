import { useMemo, useState, type KeyboardEvent } from "react";
import { PencilSimple, Trash, X } from "@phosphor-icons/react";
import {
  cellFor,
  credLabel,
  credName,
  isOwnerless,
  hostSprayServices,
  isPlaceholderSecret,
  isReuseAttempt,
  overallState,
  scopeLabel,
  usernameLabel,
} from "../../../engines/credentials/index";
import { isDialogOpen, isTypingTarget } from "../../../lib/keys";
import type { CredAttempt, Credential, Username } from "../../../types/credentials";
import type { Host } from "../../../types/host";
import type { Service } from "../../../types/service";
import { Button, Chip, IconButton } from "../../../ui/index";
import { AccessGrantDialog } from "../AccessGrants/AccessGrants";
import { DockWork } from "../DockWork/DockWork";
import { StateChip } from "../InventoryList/InventoryList";
import { MaskedSecret } from "../MaskedSecret/MaskedSecret";
import { useCredentialMutations } from "../queries";
import { dockTabs } from "../selection";
import { hostLabel } from "../../../lib/hostName";
import "./CredentialDock.scss";

interface Props {
  eid: string;
  cred: Credential;
  /** The raw credential list, for matched users. */
  all: Credential[];
  /** The credentials as listed (cracked hashes folded), for the username spray. */
  creds: Credential[];
  hosts: Host[];
  servicesByHost: Map<string, Service[]>;
  attempts: CredAttempt[];
  usernames: Username[];
  /** Close (X or Esc): deselects, and the dock goes. */
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCracked: (password: Credential) => void;
}

/** Where this credential works, as the matrix sees it: one entry per host and service cell that is admin or valid, admin first. */
function worksOn(
  cred: Credential,
  hosts: Host[],
  servicesByHost: Map<string, Service[]>,
  attempts: CredAttempt[],
): { level: "admin" | "valid"; where: string }[] {
  const out: { level: "admin" | "valid"; where: string }[] = [];
  for (const host of hosts) {
    const services = servicesByHost.get(host.id) ?? [];
    for (const service of hostSprayServices(host, services)) {
      const { state } = cellFor(cred, host, services, service, attempts);
      if (state === "admin" || state === "valid") out.push({ level: state, where: `${hostLabel(host)} ${service.toUpperCase()}` });
    }
  }
  return out.sort((a, b) => Number(b.level === "admin") - Number(a.level === "admin"));
}

/**
 * The hosts this credential was found again on by password reuse, in host order. Reuse is no service result, so it is
 * never a matrix cell nor under Works on.
 */
function reusedOn(cred: Credential, hosts: Host[], attempts: CredAttempt[]): string[] {
  const on = new Set(attempts.filter((a) => a.credId === cred.id && !a.usernameId && isReuseAttempt(a)).map((a) => a.hostId));
  return hosts.filter((h) => on.has(h.id)).map((h) => hostLabel(h));
}

/** One fact: a 72px label, then the value on one line (a line per entry for a list), truncating with a tooltip. */
function Fact({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div className="credential-dock__fact">
      <dt className="credential-dock__fact-label">{label}</dt>
      <dd className="credential-dock__fact-value" title={title}>{children}</dd>
    </div>
  );
}

/**
 * The selected credential, docked to the right of the list (design spec §2.9). Top to bottom: the header (name, best
 * result, Edit, Delete, Close), the secret row (type · scope, the masked secret), the facts, then the work tabs over
 * their commands, the only part that scrolls.
 */
export function CredentialDock({ eid, cred, all, creds, hosts, servicesByHost, attempts, usernames, onClose, onEdit, onDelete, onCracked }: Props) {
  const [converting, setConverting] = useState(false);
  const label = credLabel(cred);
  const name = credName(cred);
  const placeholder = isPlaceholderSecret(cred);
  const ownerless = isOwnerless(cred);
  const works = useMemo(() => worksOn(cred, hosts, servicesByHost, attempts), [cred, hosts, servicesByHost, attempts]);
  const reused = useMemo(() => reusedOn(cred, hosts, attempts), [cred, hosts, attempts]);
  const tabs = useMemo(() => dockTabs(cred, { hosts, servicesByHost, usernames }), [cred, hosts, servicesByHost, usernames]);
  const matched = ownerless ? all.filter((c) => c.fromSecretId === cred.id) : [];
  const scopeHost = cred.scope === "local" && cred.localHostId ? hostLabel(hosts.find((h) => h.id === cred.localHostId)) : "";
  const scope = `${scopeLabel(cred)}${scopeHost ? ` on ${scopeHost}` : ""}`;

  // Esc closes the dock, after any overlay and never from a field (Esc only escapes).
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || isDialogOpen() || isTypingTarget(e.target)) return;
    e.preventDefault();
    onClose();
  };

  return (
    <section aria-label="Credential" onKeyDown={onKeyDown} className="credential-dock">
      <header data-testid="dock-header" className="credential-dock__header">
        <div className="credential-dock__title">
          <span className="credential-dock__name" title={name}>{name}</span>
          {works.length > 0 ? (
            // Only the best level: where it works is listed once, under Works on.
            <Chip variant="accent">{works[0].level}</Chip>
          ) : (
            <StateChip state={overallState(cred, hosts, servicesByHost, attempts)} />
          )}
        </div>
        <div className="credential-dock__actions">
          <IconButton icon={PencilSimple} label={`Edit ${label}`} onClick={onEdit} />
          <IconButton icon={Trash} tone="destructive" label={`Delete ${label}`} onClick={onDelete} />
          <IconButton icon={X} label="Close credential" shortcut="Esc" onClick={onClose} />
        </div>
      </header>
      <div data-testid="dock-secret" className="credential-dock__secret">
        <span data-testid="dock-kind" className="credential-dock__kind" title={`${cred.type}, ${scope}`}>
          {cred.type}
          <span aria-hidden className="credential-dock__dot">·</span>
          {scope}
        </span>
        {placeholder ? (
          <span className="credential-dock__muted">no secret</span>
        ) : (
          <MaskedSecret secret={cred.secret} label={`secret for ${label}`} />
        )}
      </div>
      <div className="credential-dock__about">
        <dl data-testid="dock-facts" className="credential-dock__facts">
          <Fact label="Source" title={cred.source ?? undefined}>{cred.source || <span className="credential-dock__muted">unknown</span>}</Fact>
          <Fact label="Works on">
            {works.length === 0 ? (
              <span className="credential-dock__muted">nothing yet</span>
            ) : (
              works.map((w) => <span key={w.where} className="credential-dock__line" title={w.where}>{w.where}</span>)
            )}
          </Fact>
          {reused.length > 0 && (
            <Fact label="Reused on">
              {reused.map((h) => <span key={h} className="credential-dock__line" title={`same password, reused on ${h}`}>{h}</span>)}
            </Fact>
          )}
          {ownerless && (
            <Fact label="Matched users" title={matched.map((c) => usernameLabel(c)).join(", ") || undefined}>
              {matched.length > 0 ? matched.map((c) => usernameLabel(c)).join(", ") : <span className="credential-dock__muted">no user matched yet</span>}
            </Fact>
          )}
        </dl>
        {placeholder && !ownerless && (
          <Button className="credential-dock__convert" onClick={() => setConverting(true)}>Convert to access-only</Button>
        )}
      </div>
      {tabs.length > 0 && (
        <DockWork
          key={cred.id}
          eid={eid}
          cred={cred}
          tabs={tabs}
          hosts={hosts}
          servicesByHost={servicesByHost}
          attempts={attempts}
          usernames={usernames}
          creds={creds}
          onCracked={onCracked}
        />
      )}
      {converting && <ConvertDialog eid={eid} cred={cred} hosts={hosts} onClose={() => setConverting(false)} />}
    </section>
  );
}

/** A placeholder secret has nothing to try: keep the username and record the access instead. */
export function ConvertDialog({ eid, cred, hosts, onClose }: { eid: string; cred: Credential; hosts: Host[]; onClose: () => void }) {
  const { convert } = useCredentialMutations(eid);
  return (
    <AccessGrantDialog
      title={`Convert ${credLabel(cred)} to access-only`}
      description="It has no secret to try. Keep the username and record the access instead."
      action="Convert"
      hosts={hosts}
      pending={convert.isPending}
      onClose={onClose}
      onSubmit={(grant, onError) => convert.mutate({ credId: cred.id, grant }, { onSuccess: onClose, onError: (e) => onError(e.message) })}
    />
  );
}
