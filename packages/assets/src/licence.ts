/**
 * Which assets a game that is sold may ship (slice 70): an allow-list, and a record of where every file
 * came from. What is not known to be allowed is refused.
 */
export const ASSET_LICENCES: Readonly<Record<string, { credit: boolean; shareAlike?: boolean }>> = {
  "CC0-1.0": { credit: false }, "CC-BY-4.0": { credit: true }, "CC-BY-3.0": { credit: true }, MIT: { credit: true }, "Apache-2.0": { credit: true },
  "BSD-3-Clause": { credit: true }, "OFL-1.1": { credit: true },
  /** Made by or for the game's owner, who holds the rights. */ Owned: { credit: false },
};
export interface AssetRecord {
  file: string;
  kind: "model" | "texture" | "sound" | "font" | "other";
  licence: string;
  author: string;
  /** Where it came from: a page, or how it was made. */
  source: string;
  sha256?: string;
  bytes?: number;
}
export interface LicenceReport { pass: boolean; refused: { file: string; why: string }[]; credits: string[]; bytes: number }

/** Checks every record, and, with `files`, that no file goes without one. */
export function checkAssets(records: readonly AssetRecord[], o: { files?: readonly string[]; allow?: Readonly<Record<string, { credit: boolean }>>; maxBytes?: number } = {}): LicenceReport {
  const allow = o.allow ?? ASSET_LICENCES, refused: LicenceReport["refused"] = [], credits: string[] = [], seen = new Set<string>();
  let bytes = 0;
  for (const r of records) {
    const no = (why: string) => refused.push({ file: r.file, why });
    if (seen.has(r.file)) no("recorded twice");
    seen.add(r.file);
    bytes += r.bytes ?? 0;
    const rule = Object.hasOwn(allow, r.licence) ? allow[r.licence] : undefined;
    if (!rule) no(`the licence "${r.licence || "none"}" is not on the allow-list`);
    if (!r.author?.trim()) no("no author");
    if (!r.source?.trim()) no("no source");
    if (rule?.credit) credits.push(`${r.file}: ${r.author}, ${r.licence}, ${r.source}`);
  }
  for (const f of o.files ?? []) if (!seen.has(f)) refused.push({ file: f, why: "no record of where it came from" });
  if (o.maxBytes !== undefined && bytes > o.maxBytes) refused.push({ file: "all", why: `${bytes} bytes together, over ${o.maxBytes}` });
  return { pass: !refused.length, refused, credits, bytes };
}
