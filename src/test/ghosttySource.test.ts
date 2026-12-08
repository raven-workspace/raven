import { describe, expect, it } from "vitest";
import { releaseBuild } from "../../scripts/ghostty-source.mjs";

// scripts/ghostty-source.mjs builds libghostty-vt in ReleaseFast for a release build and ReleaseSafe for everything
// else (RAV-210). Only the arguments before the first `--` decide: the rest go to the program cargo runs, or to cargo.
const mode = (command: string) => (releaseBuild(command.split(" ")) ? "ReleaseFast" : "ReleaseSafe");

describe("ghostty-source: the Zig mode for libghostty-vt", () => {
  it("uses ReleaseSafe for dev and test builds", () => {
    expect(mode("tauri dev --features terminal --config src-tauri/tauri.overhaul.conf.json")).toBe("ReleaseSafe");
    expect(mode("cargo test --manifest-path src-tauri/Cargo.toml --features terminal")).toBe("ReleaseSafe");
    expect(mode("npx tauri build --debug")).toBe("ReleaseSafe");
    expect(mode("node_modules/.bin/tauri build -d")).toBe("ReleaseSafe");
    expect(mode("cargo build --profile dev")).toBe("ReleaseSafe");
  });

  it("uses ReleaseFast for release builds", () => {
    expect(mode("npx tauri build")).toBe("ReleaseFast");
    expect(mode("npx tauri build -- --locked")).toBe("ReleaseFast");
    expect(mode("tauri dev --release")).toBe("ReleaseFast");
    expect(mode("cargo build --release --features terminal")).toBe("ReleaseFast");
    expect(mode("cargo test -r")).toBe("ReleaseFast");
    expect(mode("cargo build -rq")).toBe("ReleaseFast");
    expect(mode("cargo build --profile release")).toBe("ReleaseFast");
    expect(mode("cargo build --profile=release")).toBe("ReleaseFast");
  });

  it("ignores the arguments after --", () => {
    expect(mode("cargo run --features terminal -- -r")).toBe("ReleaseSafe");
    expect(mode("cargo test --features terminal -- --release")).toBe("ReleaseSafe");
    expect(mode("npx tauri build -- -- -d")).toBe("ReleaseFast");
    expect(mode("tauri dev --features terminal -- -r")).toBe("ReleaseSafe");
  });

  it("doesn't read a flag's value as a short flag", () => {
    expect(mode("cargo test -p raven -F terminal")).toBe("ReleaseSafe");
  });
});
