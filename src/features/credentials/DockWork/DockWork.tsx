import { useState, type FormEvent } from "react";
import {
  buildRoastCommands,
  buildTestCommands,
  buildUsernameSprayCommands,
  credLabel,
  getCrackingCommands,
  identifyHash,
  type CommandSet,
} from "../../../engines/credentials/index";
import type { CredAttempt, Credential, Username } from "../../../types/credentials";
import type { Host } from "../../../types/host";
import type { Service } from "../../../types/service";
import { Button, CommandBlock, Dialog, Field, Input } from "../../../ui/index";
import { ScrollArea } from "../../../ui/shadcn/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../ui/shadcn/tabs";
import { MASK } from "../MaskedSecret/MaskedSecret";
import { useCredentialMutations } from "../queries";
import type { DockTab } from "../selection";
import { TestCommands } from "../TestCommands/TestCommands";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import { useEngagement } from "../../engagements/queries";
import "./DockWork.scss";

/** Plaintext for a hash. The server records a linked password; the hash then folds into it. */
export function CrackDialog({ eid, hash, onClose, onCracked }: {
  eid: string;
  hash: Credential;
  onClose: () => void;
  onCracked?: (password: Credential) => void;
}) {
  const { crack } = useCredentialMutations(eid);
  const [plaintext, setPlaintext] = useState("");
  const [error, setError] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (crack.isPending) return;
    if (plaintext === "") return setError("Enter the cracked password");
    setError(undefined);
    crack.mutate(
      { hashId: hash.id, plaintext },
      {
        onSuccess: (password) => {
          onCracked?.(password);
          onClose();
        },
        onError: (err) => setError(err.message),
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Crack ${credLabel(hash)}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="crack-form" variant="primary" disabled={crack.isPending}>Save password</Button>
        </>
      }
    >
      <form id="crack-form" onSubmit={submit} noValidate>
        <Field label="Plaintext" error={error}>
          <Input autoFocus mono type="password" autoComplete="off" value={plaintext} onChange={(e) => setPlaintext(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

const TAB_LABEL: Record<DockTab, string> = {
  crack: "Crack",
  test: "Test",
  shares: "Shares",
  spray: "Spray at usernames",
  roast: "Roast",
};

interface Props {
  eid: string;
  cred: Credential;
  tabs: DockTab[];
  hosts: Host[];
  servicesByHost: Map<string, Service[]>;
  attempts: CredAttempt[];
  usernames: Username[];
  /** The credentials as listed (cracked hashes folded). */
  creds: Credential[];
  onCracked?: (password: Credential) => void;
}

function CrackPane({ eid, cred, onCracked }: { eid: string; cred: Credential; onCracked?: (password: Credential) => void }) {
  const { setCrackStatus } = useCredentialMutations(eid);
  const [cracking, setCracking] = useState(false);
  const candidates = identifyHash(cred.secret, "windows");
  // The stored type wins over the top guess, so the command matches what the user chose.
  const cand = candidates.find((c) => c.name === cred.hashType) ?? candidates[0];
  const cmds = getCrackingCommands(cred.secret, cand);
  // The displayed command is built from the mask, never from the hash, so nothing can leak.
  const shown = getCrackingCommands(MASK, cand);
  const dead = cred.crackStatus === "uncrackable";
  const to = useSendToTerminal();
  const send = (text: string, what: string) => (to ? { onSend: () => to.type(text), sendLabel: `Send ${what} command to terminal` } : {});
  return (
    <div className="dock-work__crack">
      <div className="dock-work__crack-actions">
        <Button variant="primary" onClick={() => setCracking(true)}>Record plaintext</Button>
        {dead ? (
          <Button onClick={() => setCrackStatus.mutate({ id: cred.id, status: "uncracked" })}>Reset</Button>
        ) : (
          <Button onClick={() => setCrackStatus.mutate({ id: cred.id, status: "uncrackable" })}>Mark uncrackable</Button>
        )}
        <span className="dock-work__hash-type">{cred.hashType ?? cand?.name ?? "unknown type"}</span>
      </div>
      {setCrackStatus.error && <p role="alert" className="dock-work__error">{setCrackStatus.error.message}</p>}
      {(cmds.hashcat || cmds.john) && (
        <div className="dock-work__commands">
          {cmds.hashcat && <CommandBlock text={shown.hashcat ?? ""} copyText={cmds.hashcat} copyLabel="Copy hashcat command" {...send(cmds.hashcat, "hashcat")} />}
          {cmds.john && <CommandBlock text={cmds.john} copyText={cmds.john} copyLabel="Copy john command" {...send(cmds.john, "john")} />}
        </div>
      )}
      {cracking && <CrackDialog eid={eid} hash={cred} onClose={() => setCracking(false)} onCracked={onCracked} />}
    </div>
  );
}

/**
 * The dock's work (design spec §2.9): the tabs that apply, always in view over a hairline, then the open tab's
 * commands, the only part of the dock that scrolls. Test has one nxc command per service and auth mode for the hosts
 * not yet tried; Shares, `nxc smb … --shares` on every SMB host, the ones it already works on included.
 */
export function DockWork({ eid, cred, tabs, hosts, servicesByHost, attempts, usernames, creds, onCracked }: Props) {
  const engagement = useEngagement(eid);
  const [tab, setTab] = useState<DockTab>(tabs[0]);
  if (tabs.length === 0) return null;
  const active = tabs.includes(tab) ? tab : tabs[0];
  const domain = cred.domain || engagement.data?.domain || undefined;

  const commandsFor = (t: Exclude<DockTab, "crack">, secretMask?: string): CommandSet & { usersFile?: string } => {
    const base = { cred, hosts, servicesByHost, attempts, domain, secretMask };
    switch (t) {
      case "test":
        return buildTestCommands(base);
      case "shares":
        return buildTestCommands({ ...base, services: ["smb"], extraFlags: "--shares", teeSuffix: "shares", includeWorking: true });
      case "roast":
        return buildRoastCommands({ cred, hosts, servicesByHost, domain, secretMask });
      case "spray":
        return buildUsernameSprayCommands({ passwordCred: cred, usernames, hosts, servicesByHost, attempts, domain, credentials: creds, secretMask });
    }
  };

  return (
    <Tabs value={active} onValueChange={(v) => setTab(v as DockTab)} className="dock-work">
      <div className="dock-work__bar">
        <TabsList aria-label="Credential work">
          {tabs.map((t) => (
            <TabsTrigger key={t} value={t}>{TAB_LABEL[t]}</TabsTrigger>
          ))}
        </TabsList>
      </div>
      <ScrollArea className="dock-work__scroll">
        <TabsContent value={active} aria-label={TAB_LABEL[active]} className="dock-work__panel">
          {active === "crack" ? (
            <CrackPane eid={eid} cred={cred} onCracked={onCracked} />
          ) : (
            <TestCommands set={commandsFor(active)} shown={commandsFor(active, MASK)} />
          )}
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
