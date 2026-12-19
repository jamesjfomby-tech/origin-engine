/**
 * Run a realm server.
 *   npm run server -- [--port 8787] [--host 127.0.0.1] [--data .realm] [--seed 7] [--load-test]
 * --load-test accepts client spawn hints (for k6) and disables the spawn protection zone.
 * Without --data the realm is kept in memory only.
 */
import { FileStore } from "./journal.ts";
import { RealmServer } from "./server.ts";
import { configurePlatform } from "../../core/src/platform.ts";
import { nodePlatform } from "../../platform/src/node.ts";

// The server is an app's composition root: inner rings reach the host through this (spec 25.1).
configurePlatform(nodePlatform());

const argv = process.argv.slice(2);
const arg = (name: string, d?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1]! : d;
};
const loadTest = argv.includes("--load-test");
const data = arg("data");
const server = new RealmServer({
  spec: { seed: Number(arg("seed", "7")) },
  port: Number(arg("port", "8787")),
  host: arg("host", "127.0.0.1"),
  store: data ? new FileStore(data) : undefined,
  allowSpawnHint: loadTest,
  protectRadius: loadTest ? 0 : 8,
  visibleCap: Number(arg("visible-cap", "300")),
  maxMessageRate: loadTest ? 200 : 120,
});
const port = await server.listen();
console.log(`realm listening on ws://${arg("host", "127.0.0.1")}:${port} (metrics: http://${arg("host", "127.0.0.1")}:${port}/metrics)${data ? `, data in ${data}` : ", in memory"}`);
const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
