// A bundler finds the worker through this form. The single-file page swaps this module for one
// that starts the same worker from its own text (tools/build-browser).
export const spawn = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
