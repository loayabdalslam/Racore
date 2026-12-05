/**
 * `racore agents status [--json]` - the CLI Status Protocol surface.
 *
 * Emits a stable, versioned document describing every agent CLI and AI IDE on
 * this machine, the models they expose, whether they speak ACP, and the launch
 * command. Tools (scripts, dashboards, other agents) can consume the JSON form.
 */
import { readFileSync } from "node:fs";
import { buildStatusDocument, renderStatusText } from "./lib/agents/status-protocol";
import { getAgentCatalog, loadAgentRegistry, scanAgentCatalog } from "./lib/agents/registry";

function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: string;
    };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const json = process.env["RACORE_JSON"] === "1";
const registry = loadAgentRegistry();
const cached = registry.catalog;
const forceScan = process.env["RACORE_AGENTS_SCAN"] === "1" || !cached;

const catalog = forceScan ? scanAgentCatalog() : cached;
const latestRegistry = loadAgentRegistry();

const document = buildStatusDocument(catalog, {
  racoreVersion: readVersion(),
  cwd: process.cwd(),
  defaultModelFor: (targetId) => latestRegistry.targets[targetId]?.model ?? undefined,
});

if (json) {
  console.log(JSON.stringify(document, null, 2));
} else {
  console.log(renderStatusText(document));
}
