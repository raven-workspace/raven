// What a headless xterm.js does with each of a batch of byte streams, for the output filter's check (RAV-81,
// src-tauri/src/terminal/output_filter.rs): the OSCs and DCSs it runs, the titles it sets, what it would type into
// the shell (its answers to queries), and the rows it ends up with. src-tauri/tests/output_filter_xterm.rs plays each
// stream raw and filtered and compares the two.
//
// Reads a JSON array of hex strings on stdin and prints a JSON array of results, one per stream, in order. Each
// stream gets a fresh terminal of 40x4, written in one go.
//
//   node --experimental-strip-types --no-warnings scripts/xterm-dispatch.ts < streams.json
import { readFileSync } from "node:fs";
import headless from "@xterm/headless";
import { allRows } from "../src/engines/terminal/screenRows.ts";

/** Every OSC xterm.js 6 handles, and others targets send, so each dispatch is seen. */
const OSC_IDS = [0, 1, 2, 4, 7, 8, 9, 10, 11, 12, 52, 104, 110, 111, 112, 133, 777, 1337, 5522];

interface Ran {
  oscs: [number, string][];
  dcss: string[];
  titles: string[];
  replies: string[];
  rows: string[];
}

async function play(bytes: Uint8Array): Promise<Ran> {
  const term = new headless.Terminal({ cols: 40, rows: 4, scrollback: 100, allowProposedApi: true });
  const ran: Ran = { oscs: [], dcss: [], titles: [], replies: [], rows: [] };
  // Recorded, then left to xterm.js's own handlers, so it still acts on each as it would.
  for (const id of OSC_IDS) {
    term.parser.registerOscHandler(id, (data) => {
      ran.oscs.push([id, data]);
      return false;
    });
  }
  term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, (data) => {
    ran.dcss.push(`$q${data}`);
    return false;
  });
  term.onTitleChange((title) => ran.titles.push(title));
  term.onData((data) => ran.replies.push(data));
  term.onBinary((data) => ran.replies.push(data));
  await new Promise<void>((resolve) => term.write(bytes, resolve));
  ran.rows = allRows(term.buffer.active);
  term.dispose();
  return ran;
}

const streams: string[] = JSON.parse(readFileSync(0, "utf8"));
const results: Ran[] = [];
for (const stream of streams) results.push(await play(new Uint8Array(Buffer.from(stream, "hex"))));
process.stdout.write(JSON.stringify(results));
