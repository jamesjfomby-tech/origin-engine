import { formatStudio, runStudio } from "./studio.ts";

const mode = process.argv.includes("--adaptive") ? "adaptive" : "off";
const report = await runStudio({ optimization: mode, frames: 40 });
console.log(formatStudio(report));
