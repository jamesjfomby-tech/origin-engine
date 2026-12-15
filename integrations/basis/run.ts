import type { FolderResult } from "../../tools/lib/result.ts";

/** Basis Universal is not bundled. Raw RGBA that matches its size can be uploaded. */
export function acceptTexture(width: number, height: number, rgba: Uint8Array): { ok: boolean; reason: string } {
  if (width < 1 || height < 1) return { ok: false, reason: "Texture size must be positive." };
  if (rgba.length !== width * height * 4) {
    return { ok: false, reason: "Byte length is not width*height*4. A Basis transcoder is not bundled." };
  }
  return { ok: true, reason: "RGBA8 matches its dimensions." };
}

export async function run(): Promise<FolderResult> {
  const good = acceptTexture(2, 2, new Uint8Array(16));
  const bad = acceptTexture(2, 2, new Uint8Array(8));
  return {
    name: "basis",
    ok: good.ok && !bad.ok,
    detail: `${good.reason} Rejected a short buffer.`,
  };
}
