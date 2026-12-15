import { run } from "./run.ts";

const result = await run();
console.log(`${result.name}: ${result.ok ? "ok" : "fail"} — ${result.detail}`);
if (!result.ok) process.exitCode = 1;
