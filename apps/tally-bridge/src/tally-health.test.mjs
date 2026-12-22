import test from "node:test";
import assert from "node:assert/strict";
import { parseListeners, summarizeListeners, tallyHealth } from "./tally-health.mjs";

test("port ownership follows Tally PID across sessions without returning other tasks", () => {
  const rows = [
    '"agent.exe","10","Services","0","100 K"',
    '"tally.exe","11","RDP-Tcp#4","5","100 K"',
    '"TallyPrime.exe","12","Console","1","100 K"',
    '"other.exe","13","Console","1","100 K"',
  ];
  const tcp = [
    "TCP 0.0.0.0:9000 0.0.0.0:0 LISTENING 11",
    "TCP 127.0.0.1:9001 0.0.0.0:0 LISTENING 12",
    "TCP 127.0.0.1:5000 127.0.0.1:9000 ESTABLISHED 11",
    "TCP 0.0.0.0:80 0.0.0.0:0 LISTENING 13",
  ];
  assert.deepEqual(summarizeListeners(9000, parseListeners(rows.join("\r\n"), tcp.join("\r\n"), 10)), {
    port: 9000, agentSession: 0, instances: [
      {session:5, ownsConfiguredPort:true, ports:[9000]},
      {session:1, ownsConfiguredPort:false, ports:[9001]},
    ],
  });
  assert.throws(() => parseListeners("", "", 10));
});
test("skip local checks for a remote endpoint or loaded company", () => {
  assert.deepEqual(tallyHealth("http://company.example:9000","empty",false), {collection:"empty"});
  assert.deepEqual(tallyHealth("http://127.0.0.1:9000","loaded",true), {collection:"loaded"});
});
