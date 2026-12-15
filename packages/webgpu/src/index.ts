export type BackendName = "webgpu" | "webgl";

/** Use WebGPU only when the runtime actually exposes it. Otherwise stay on WebGL. */
export function selectBackend(gpu?: unknown): { backend: BackendName; reason: string } {
  if (gpu) return { backend: "webgpu", reason: "A GPU device was provided by the host." };
  return { backend: "webgl", reason: "No WebGPU device. The studio draws with the WebGL terrain view." };
}
