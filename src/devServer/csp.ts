/**
 * SR-1 in dev builds. On desktop, `tauri dev` loads `build.devUrl` straight from Vite and never applies
 * `devCsp` (Tauri injects its CSP only into pages it serves itself), so the dev server sends the policy.
 * Vite stamps `nonce` on the scripts it injects (`html.cspNonce`), which is how its React refresh preamble
 * runs without `'unsafe-inline'`. The dev-server origins in `devCsp` name `devUrl`'s port; they're moved to
 * the port actually served, so `tauri:overhaul` (1430) and `dev:audit` get the same policy.
 */
export function devServerCsp(devCsp: string, { nonce, devUrl, port }: { nonce: string; devUrl: string; port: number }): string {
  const directives = devCsp
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => d.split(/\s+/));
  const script = directives.find(([name]) => name === "script-src");
  if (!script) throw new Error(`devCsp has no script-src: ${devCsp}`);
  const unsafe = script.filter((s) => s === "'unsafe-inline'" || s === "'unsafe-eval'");
  if (unsafe.length) throw new Error(`devCsp's script-src allows ${unsafe.join(" ")}: ${devCsp}`);
  script.push(`'nonce-${nonce}'`);

  const from = new URL(devUrl).host;
  const connect = directives.find(([name]) => name === "connect-src");
  if (connect) {
    for (let i = 1; i < connect.length; i++) {
      connect[i] = connect[i].replace(new RegExp(`^(https?|wss?)://${from.replace(/\./g, "\\.")}$`), `$1://localhost:${port}`);
    }
  }
  return directives.map((d) => d.join(" ")).join("; ");
}
