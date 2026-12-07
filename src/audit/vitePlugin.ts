import path from "node:path";
import type { Plugin } from "vite";

/**
 * Audit mode only: swaps `src/lib/api.ts` for the in-memory fake, and the Field Manual's built-in cards
 * (`src/engines/library/data/fieldManual.ts`) for `src/audit/fieldManualData.ts`, which serves synthetic cards under
 * `?library=synthetic`. Imports made from inside `src/audit/` are left alone, so the fake can still
 * `import type { Api } from "../lib/api"` and the swap can fall back to the real cards.
 */
export function auditApiPlugin(): Plugin {
  let root = process.cwd();
  const realApi = () => path.join(root, "src", "lib", "api.ts");
  const fakeApi = () => path.join(root, "src", "audit", "fakeApi.ts");
  const realFieldManual = () => path.join(root, "src", "engines", "library", "data", "fieldManual.ts");
  const auditFieldManual = () => path.join(root, "src", "audit", "fieldManualData.ts");
  const auditDir = () => path.join(root, "src", "audit") + path.sep;
  return {
    name: "raven-audit-api",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    async resolveId(source, importer, options) {
      if (!importer || importer.startsWith(auditDir())) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const id = path.normalize(resolved.id.split("?")[0]);
      if (id === realApi()) return fakeApi();
      if (id === realFieldManual()) return auditFieldManual();
      return null;
    },
  };
}
