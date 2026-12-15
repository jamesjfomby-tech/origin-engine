import { OriginEngine } from "../../packages/core/src/index.ts";

const engine = await OriginEngine.create({
  targetFPS: 60,
  optimization: "adaptive",
  visualIntegrity: "strict",
  localLearning: true,
  collectiveLearning: false,
});

await engine.loadWorld({
  name: "Canopyrest",
  seed: 35,
  dungeons: [{ id: "bellcrypt", rooms: ["gate", "hall", "sanctum"] }],
});

engine.setPose({ x: 0, y: 0, z: 40, yaw: 0, speed: 12, vx: 0, vz: -12 });
for (let i = 0; i < 120; i++) {
  engine.setPose({
    x: i * 0.4,
    y: 0,
    z: 40 - i * 0.2,
    yaw: 0,
    speed: 12,
    vx: 8,
    vz: -4,
  });
  engine.step(1 / 60);
}

const snap = engine.snapshot();
console.log(
  JSON.stringify(
    {
      world: "Canopyrest",
      strategy: snap.strategies.terrain,
      coverage: snap.coverage,
      frame: snap.frame,
      bottleneck: snap.bottleneck.classification,
    },
    null,
    2,
  ),
);
await engine.dispose();
