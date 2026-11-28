import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { devServerCsp } from "../../engines/devServerCsp";
import { ROOT } from "../conventionsRules";

const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
const devCsp: string = conf.app.security.devCsp;
const devUrl: string = conf.build.devUrl;

const directive = (csp: string, name: string) =>
  csp
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name);

describe("devServerCsp", () => {
  it("lets only same-origin and nonced scripts run", () => {
    const csp = devServerCsp(devCsp, { nonce: "abc123", devUrl, port: 1420 });
    expect(directive(csp, "script-src")).toEqual(["script-src", "'self'", "'nonce-abc123'"]);
  });

  it("keeps every other directive of devCsp", () => {
    const csp = devServerCsp(devCsp, { nonce: "n", devUrl, port: 1420 });
    for (const name of ["default-src", "style-src", "img-src", "font-src", "base-uri", "form-action", "object-src"]) {
      expect(directive(csp, name)).toEqual(directive(devCsp, name));
    }
  });

  it("moves the dev-server origins to the port actually served", () => {
    const csp = devServerCsp(devCsp, { nonce: "n", devUrl, port: 1430 });
    const connect = directive(csp, "connect-src");
    expect(connect).toContain("http://localhost:1430");
    expect(connect).toContain("ws://localhost:1430");
    expect(connect?.join(" ")).not.toContain("1420");
    expect(connect).toContain("ipc:");
  });

  it("refuses a devCsp whose script-src allows inline scripts or eval", () => {
    const opts = { nonce: "n", devUrl, port: 1420 };
    expect(() => devServerCsp("default-src 'self'; script-src 'self' 'unsafe-inline'", opts)).toThrow(/unsafe-inline/);
    expect(() => devServerCsp("default-src 'self'; script-src 'self' 'unsafe-eval'", opts)).toThrow(/unsafe-eval/);
    expect(() => devServerCsp("default-src 'self'", opts)).toThrow(/no script-src/);
  });
});
