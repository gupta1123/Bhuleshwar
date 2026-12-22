import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

// Only collect Tally listener ports and numeric session IDs for a missing
// local company. Never send Windows usernames, paths or raw Tally responses.
const run = promisify(execFile);
let sample;
export function parseListeners(tasks, sockets, agentPid) {
  const rows = [...tasks.matchAll(/^"([^"]+)","(\d+)","[^"]*","(\d+)"/gm)];
  const agent = rows.find(row => Number(row[2]) === agentPid);
  if (!agent) throw new Error("Session information unavailable");
  const instances = rows.filter(row => /^tally(?:prime|erp9)?\.exe$/i.test(row[1])).map(row => {
    const ports = new Set();
    for (const match of sockets.matchAll(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/gm)) {
      if (match[2] === row[2]) ports.add(Number(match[1]));
    }
    return { session: Number(row[3]), ports: [...ports] };
  });
  return { agentSession: Number(agent[3]), instances };
}

async function inspectLocalTally() {
  const command = async (name, args) => (await run(join(process.env.SystemRoot || "C:\\Windows", "System32", name), args,
    { windowsHide: true, timeout: 30000, maxBuffer: 4194304 })).stdout;
  const [agent, tally, sockets] = await Promise.all([
    command("tasklist.exe", ["/FI", "PID eq " + process.pid, "/NH", "/FO", "CSV"]),
    command("tasklist.exe", ["/FI", "IMAGENAME eq tally*", "/NH", "/FO", "CSV"]),
    command("netstat.exe", ["-ano", "-p", "TCP"]),
  ]);
  return parseListeners(agent + "\n" + tally, sockets, process.pid);
}

export function localPort(url) {
  const endpoint = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) return null;
  return Number(endpoint.port || (endpoint.protocol === "https:" ? 443 : 80));
}

export function summarizeListeners(port, { agentSession, instances }) {
  return { port, agentSession, instances: instances.slice(0, 20).map(({ session, ports }) => ({
    session, ownsConfiguredPort: ports.includes(port), ports: ports.slice(0, 12),
  })) };
}

export function tallyHealth(url, collection, loaded) {
  const health = { collection };
  if (loaded || process.platform !== "win32") return health;
  const port = localPort(url);
  if (!port) return health;
  if (!sample || sample.port !== port || Date.now() - sample.started > 60000) {
    const current = { port, started: Date.now(), value: { state: "checking" } };
    sample = current;
    inspectLocalTally().then(info => {
      current.value = { state: "ok", ...summarizeListeners(port, info) };
    }).catch(() => { current.value = { state: "unavailable" }; });
  }
  return { ...health, sampledAt: new Date(sample.started).toISOString(), local: sample.value };
}
