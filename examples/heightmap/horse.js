/** The game's own horse: boxes on joints, animated by the game. Nothing here knows about the engine. */
export function createHorse(T) {
  const root = new T.Group(), coat = new T.MeshLambertMaterial({ color: 0xffffff }), dark = new T.MeshLambertMaterial({ color: 0x1d1712 }), hoof = new T.MeshLambertMaterial({ color: 0x3a332c });
  const box = new T.BoxGeometry(1, 1, 1);
  const part = (to, mat, size, at, name) => { const m = new T.Mesh(box, mat); m.scale.set(...size); m.position.set(...at); m.name = name ?? "coat"; to.add(m); return m; };
  const joint = (to, at) => { const j = new T.Group(); j.position.set(...at); to.add(j); return j; };
  const body = joint(root, [0, 1.12, 0]);
  part(body, coat, [0.5, 0.56, 1.35], [0, 0.08, 0]);
  part(body, coat, [0.54, 0.6, 0.45], [0, 0.1, -0.5]);
  part(body, coat, [0.46, 0.62, 0.42], [0, 0.1, 0.5]);
  const neck = joint(body, [0, 0.26, 0.62]);
  part(neck, coat, [0.26, 0.78, 0.34], [0, 0.3, 0.1]);
  part(neck, dark, [0.08, 0.8, 0.16], [0, 0.36, -0.1], "mane");
  const head = joint(neck, [0, 0.68, 0.16]);
  part(head, coat, [0.22, 0.26, 0.32], [0, 0.03, 0.08]);
  part(head, coat, [0.17, 0.18, 0.34], [0, -0.03, 0.36]);
  for (const x of [-0.07, 0.07]) part(head, coat, [0.05, 0.14, 0.05], [x, 0.21, -0.02]);
  const tail = joint(body, [0, 0.28, -0.7]);
  part(tail, dark, [0.13, 0.8, 0.12], [0, -0.36, -0.06], "tail");
  const legs = [[-0.17, 0.5], [0.17, 0.5], [-0.17, -0.5], [0.17, -0.5]].map(([x, z]) => {
    const upper = joint(body, [x, -0.14, z]), lower = joint(upper, [0, -0.5, 0]);
    part(upper, coat, [0.16, 0.56, 0.2], [0, -0.24, 0]);
    part(lower, coat, [0.11, 0.44, 0.12], [0, -0.2, 0]);
    part(lower, hoof, [0.14, 0.1, 0.17], [0, -0.43, 0.02], "hoof");
    return { upper, lower };
  });
  const TAU = Math.PI * 2, rest = () => { body.position.y = 1.12; body.rotation.x = 0; neck.rotation.x = 0; head.rotation.x = 0; tail.rotation.x = 0.15; for (const l of legs) l.upper.rotation.x = l.lower.rotation.x = 0; };
  const stride = (t, offsets, reach, lift) => legs.forEach((l, i) => { const a = (t + offsets[i]) * TAU; l.upper.rotation.x = Math.sin(a) * reach; l.lower.rotation.x = Math.max(0, Math.cos(a)) * lift; });
  const clips = [
    { name: "stand", seconds: 5, frames: 16, pose(t) { rest(); neck.rotation.x = 0.1 + Math.sin(t * TAU) * 0.05; head.rotation.x = 0.2; tail.rotation.x = 0.15 + Math.sin(t * TAU * 2) * 0.12; } },
    { name: "graze", seconds: 7, frames: 20, pose(t) { rest(); const d = Math.min(1, Math.sin(t * Math.PI) * 2.2); neck.rotation.x = 1.75 * d; head.rotation.x = 0.35 * d + Math.sin(t * TAU * 5) * 0.05 * d; tail.rotation.x = 0.15 + Math.sin(t * TAU * 3) * 0.1; } },
    { name: "walk", seconds: 1.2, stride: 1.8, frames: 20, pose(t) { rest(); stride(t, [0, 0.5, 0.25, 0.75], 0.42, 0.6); body.position.y = 1.12 + Math.cos(t * TAU * 2) * 0.015; neck.rotation.x = 0.25 + Math.sin(t * TAU * 2) * 0.06; } },
    { name: "gallop", seconds: 0.44, stride: 5.2, frames: 20, pose(t) { rest(); stride(t, [0, 0.1, 0.5, 0.6], 0.95, 1.25); body.position.y = 1.16 + Math.sin(t * TAU) * 0.07; body.rotation.x = Math.sin(t * TAU + 0.8) * 0.09; neck.rotation.x = 0.62 + Math.sin(t * TAU) * 0.14; tail.rotation.x = 1.15; } },
  ];
  return { root, clips, own: (mesh) => mesh.name === "coat" };
}
/** Coats a herd has: bay, black, chestnut, grey, dun. */
export const COATS = [[0.28, 0.13, 0.06], [0.06, 0.05, 0.05], [0.42, 0.17, 0.07], [0.5, 0.5, 0.48], [0.5, 0.37, 0.2]];
