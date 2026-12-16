export type BackendName = "webgpu" | "webgl";

/** Use WebGPU only when the runtime actually exposes it. Otherwise stay on WebGL. */
export function selectBackend(gpu?: unknown): { backend: BackendName; reason: string } {
  if (gpu) return { backend: "webgpu", reason: "A GPU device was provided by the host." };
  return { backend: "webgl", reason: "No WebGPU device. The studio draws with the WebGL terrain view." };
}

export type RenderBackend = "webgl2" | "webgpu";
export type BackendRequest = "auto" | RenderBackend;

export interface BackendCaps {
  webgl2: boolean;
  webgpu: boolean;
}

export interface BackendDecision {
  backend: RenderBackend;
  requested: BackendRequest;
  reason: string;
}

/**
 * The render backend selector. WebGL 2 is the qualified default: it is the backend with
 * browser measurements behind it. WebGPU is used when it is requested and the device
 * exposes an adapter, or when it is the only backend available. A request that cannot be
 * met falls back and says why. Throws only when neither backend exists.
 */
export function decideBackend(requested: BackendRequest, caps: BackendCaps): BackendDecision {
  if (!caps.webgl2 && !caps.webgpu) {
    throw new Error("This browser exposes neither WebGL 2 nor WebGPU, so nothing can be drawn.");
  }
  if (requested === "webgpu") {
    if (caps.webgpu) return { backend: "webgpu", requested, reason: "WebGPU was requested and an adapter is available." };
    return { backend: "webgl2", requested, reason: "WebGPU was requested but no adapter is available. Drawing with WebGL 2." };
  }
  if (requested === "webgl2") {
    if (caps.webgl2) return { backend: "webgl2", requested, reason: "WebGL 2 was requested." };
    return { backend: "webgpu", requested, reason: "WebGL 2 was requested but is unavailable. Drawing with WebGPU." };
  }
  if (caps.webgl2) return { backend: "webgl2", requested, reason: "WebGL 2 is the qualified default backend." };
  return { backend: "webgpu", requested, reason: "WebGL 2 is unavailable; WebGPU is the only backend." };
}

/** Browser capability probe. Uses throwaway canvases so the real canvas stays unclaimed. */
export async function probeBackends(env: { document?: any; navigator?: any } = globalThis as any): Promise<BackendCaps> {
  let webgl2 = false;
  try {
    const c = env.document?.createElement("canvas");
    const gl = c?.getContext("webgl2");
    webgl2 = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl2 = false;
  }
  let webgpu = false;
  try {
    webgpu = !!(env.navigator?.gpu && (await env.navigator.gpu.requestAdapter()));
  } catch {
    webgpu = false;
  }
  return { webgl2, webgpu };
}
