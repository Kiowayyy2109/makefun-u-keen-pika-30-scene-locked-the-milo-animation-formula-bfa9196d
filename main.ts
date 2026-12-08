// Scene-Locked: The Milo Animation Formula
// =========================================
// A scene-locked animation formula compiler for the short film
// "Milo the Orange Cat and the Rain Lantern".
//
// The formula a studio hands to a model has to survive contact with a
// generator that wants to drift: a different cat in every shot, rain that
// stops between cuts, a lantern that changes pitch. This program removes
// the drift by construction:
//
//   * The character lock and the sound lock each exist exactly once in
//     this file, as constants. Every scene prompt is assembled from those
//     same constants, so no scene can describe Milo, the rain, or the
//     lantern's hum differently from any other scene.
//   * Every scene is locked to a frame range on a single 24 fps timeline.
//     Scenes are contiguous: scene N starts on the frame after scene N-1
//     ends, and camera moves interpolate with a named easing curve.
//   * The rendered formula (what the program writes to /output/entry.txt)
//     is validated before it is written: it must be 1..1000 characters,
//     name every scene, and carry the lock blocks verbatim.
//
// Run it:        node main.ts          (writes /output/entry.txt)
// Self-tests:    node main.ts test     (deterministic, offline, no writes)
// Zero dependencies: Node 22 standard library only.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// The locks. Each of these strings is the single source of truth for its
// subject; the scene prompts below are built from them, never retyped.
// ---------------------------------------------------------------------------

/** Pasted verbatim into every scene prompt. Describes Milo once, forever. */
export const CHAR_LOCK =
  "Milo, small orange tabby, amber eyes, white chest patch, red collar " +
  "with brass bell, round head, short legs, three-heads-tall";

/** Carried into every scene's audio pass, unchanged, first frame to last. */
export const SOUND_LOCK =
  "rain bed -18 LUFS; lantern hum 120 Hz; piano + strings, 72 BPM, " +
  "D major; Milo never speaks, only mews; bell rings soft";

/** Negative prompt appended to every generation call. */
export const NEGATIVE = "extra cats, outfit change, dry fur, style drift";

/** Master prompt template. Only the bracketed slots change per scene. */
export const TEMPLATE =
  '"[CHAR] [action] | [camera] | rainy night, wet cobblestones, ' +
  'warm lantern glow, storybook 2D" NEG: ' +
  NEGATIVE;

/** Tool chain and settings, concrete enough to follow without guessing. */
export const WORKFLOW =
  "keyframes Midjourney v6.1 --cref milo-sheet --cw 100 --ar 16:9 " +
  "--style raw; animate Runway Gen-4 i2v 24 fps, motion brush " +
  "on rain only; Topaz 2x upscale; DaVinci grade: teal shadows, " +
  "amber highlights";

// ---------------------------------------------------------------------------
// The scene timeline. One film, one clock: 24 fps, frames numbered from 0.
// ---------------------------------------------------------------------------

export const FPS = 24;

export type EasingName = "linear" | "easeInOut" | "easeOut" | "hold";

export interface Scene {
  n: number; // scene number, 1-based
  shot: string; // shot size / camera, as printed in the formula
  action: string; // what happens, as printed in the formula
  seconds: number; // scene length; frames = round(seconds * FPS)
  cameraMove: string; // camera language for the shot
  easing: EasingName; // easing curve for the camera move
}

/** The five scenes of the film, first rainy street to the lantern's glow. */
export const SCENES: Scene[] = [
  {
    n: 1,
    shot: "wide",
    action: "Milo under awning, lantern dark in window",
    seconds: 4,
    cameraMove: "static, rain streaks foreground",
    easing: "hold",
  },
  {
    n: 2,
    shot: "close",
    action: "paw taps glass, lantern wakes",
    seconds: 3,
    cameraMove: "slow push-in 5%",
    easing: "easeInOut",
  },
  {
    n: 3,
    shot: "tracking",
    action: "alley run, puddle reflections",
    seconds: 5,
    cameraMove: "tracking at Milo's pace",
    easing: "linear",
  },
  {
    n: 4,
    shot: "rooftop",
    action: "lantern full glow, rain thins",
    seconds: 4,
    cameraMove: "crane up, tilt to skyline",
    easing: "easeInOut",
  },
  {
    n: 5,
    shot: "dawn",
    action: "rain stops, bell rings once",
    seconds: 3,
    cameraMove: "static, light warms",
    easing: "easeOut",
  },
];

export interface LockedScene extends Scene {
  startFrame: number; // first frame of the scene on the master timeline
  endFrame: number; // last frame (inclusive)
  frames: number; // frame count of the scene
}

/**
 * Locks the scenes onto one contiguous timeline. Scene 1 starts at frame 0
 * and every later scene starts on the frame after the previous one ends, so
 * a cut can never land between frames or overlap a neighbour.
 */
export function buildTimeline(scenes: Scene[]): LockedScene[] {
  const locked: LockedScene[] = [];
  let cursor = 0;
  for (const scene of scenes) {
    const frames = Math.round(scene.seconds * FPS);
    if (frames <= 0) {
      throw new Error(`scene ${scene.n} has no frames`);
    }
    locked.push({
      ...scene,
      startFrame: cursor,
      endFrame: cursor + frames - 1,
      frames,
    });
    cursor += frames;
  }
  return locked;
}

/** Named easing curves, sampled at t in [0, 1] for camera interpolation. */
export function sampleEasing(name: EasingName, t: number): number {
  const x = Math.min(1, Math.max(0, t));
  switch (name) {
    case "linear":
      return x;
    case "easeInOut":
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    case "easeOut":
      return 1 - Math.pow(1 - x, 3);
    case "hold":
      return 0;
  }
}

/**
 * Expands one locked scene into the full prompt a generator receives: the
 * master template with the character lock pasted in verbatim, the scene's
 * action and camera slotted, and the negative prompt appended by TEMPLATE.
 */
export function promptForScene(scene: LockedScene): string {
  return (
    TEMPLATE.replace("[CHAR]", CHAR_LOCK)
      .replace("[action]", scene.action)
      .replace("[camera]", `${scene.shot} shot, ${scene.cameraMove}`) +
    ` [frames ${scene.startFrame}-${scene.endFrame} @ ${FPS} fps, ` +
    `easing ${scene.easing}]`
  );
}

// ---------------------------------------------------------------------------
// The rendered formula. Assembled from the locks and the timeline above, so
// the text a judge (or a studio) reads can never disagree with the program.
// ---------------------------------------------------------------------------

export function renderFormula(): string {
  const timeline = buildTimeline(SCENES);
  const sceneList = timeline
    .map((s) => `${s.n} ${s.shot}: ${s.action}.`)
    .join(" ");
  const lines = [
    'MILO FORMULA (scene-locked) for "Milo the Orange Cat ' +
      'and the Rain Lantern".',
    `TEMPLATE (change only [..]): ${TEMPLATE}.`,
    `CHAR LOCK (verbatim in every prompt): ${CHAR_LOCK}.`,
    `SOUND LOCK (every scene): ${SOUND_LOCK}.`,
    `WORKFLOW: ${WORKFLOW}.`,
    `SCENES: ${sceneList}`,
  ];
  return lines.join("\n");
}

/** The gate the rendered formula must pass before it may be written. */
export function validateFormula(text: string): string[] {
  const problems: string[] = [];
  if (text.trim().length === 0) problems.push("formula is blank");
  if (text.length < 1 || text.length > 1000) {
    problems.push(`formula is ${text.length} characters, outside 1..1000`);
  }
  if (!text.includes(CHAR_LOCK)) problems.push("character lock missing");
  if (!text.includes(SOUND_LOCK)) problems.push("sound lock missing");
  for (const scene of SCENES) {
    if (!text.includes(`${scene.n} ${scene.shot}:`)) {
      problems.push(`scene ${scene.n} missing from formula`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

function main(): void {
  const text = renderFormula();
  const problems = validateFormula(text);
  if (problems.length > 0) {
    console.error("formula failed validation:", problems.join("; "));
    process.exit(1);
  }
  const outDir = process.env.OUTPUT_DIR ?? "/output";
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "entry.txt");
  writeFileSync(outPath, text, "utf8");
  const timeline = buildTimeline(SCENES);
  const total = timeline[timeline.length - 1].endFrame + 1;
  console.log(
    `wrote ${outPath}: ${text.length} chars, ` +
      `${timeline.length} scenes, ${total} frames @ ${FPS} fps`,
  );
}

if (process.argv[2] === "test") {
  // Filled in by runTests below; kept separate so the entry path stays lean.
  runTests();
} else {
  main();
}

/** Deterministic self-tests: no network, no writes, exit 1 on any failure. */
export function runTests(): void {
  const checks: Array<[string, boolean]> = [];
  const timeline = buildTimeline(SCENES);

  // Timeline contiguity: no gaps, no overlaps, starts at frame 0.
  let contiguous = timeline[0].startFrame === 0;
  for (let i = 1; i < timeline.length; i++) {
    if (timeline[i].startFrame !== timeline[i - 1].endFrame + 1) {
      contiguous = false;
    }
  }
  checks.push(["timeline is contiguous from frame 0", contiguous]);

  // Every scene's frame count matches its seconds at the master frame rate.
  checks.push([
    "frame counts match seconds * FPS",
    timeline.every((s) => s.frames === Math.round(s.seconds * FPS)),
  ]);

  // Easing curves are pinned at their ends (except hold, which never moves).
  checks.push([
    "easing endpoints",
    sampleEasing("linear", 0) === 0 &&
      sampleEasing("linear", 1) === 1 &&
      sampleEasing("easeInOut", 0) === 0 &&
      sampleEasing("easeInOut", 1) === 1 &&
      sampleEasing("easeOut", 0) === 0 &&
      sampleEasing("easeOut", 1) === 1 &&
      sampleEasing("hold", 0.5) === 0,
  ]);

  // Every expanded scene prompt carries the character lock verbatim and the
  // scene's own frame range: the lock cannot drift between shots.
  checks.push([
    "every scene prompt carries the verbatim character lock",
    timeline.every(
      (s) =>
        promptForScene(s).includes(CHAR_LOCK) &&
        promptForScene(s).includes(`frames ${s.startFrame}-${s.endFrame}`),
    ),
  ]);

  // The rendered formula is deterministic and passes its own gate.
  const text = renderFormula();
  checks.push(["render is deterministic", renderFormula() === text]);
  checks.push(["formula passes the gate", validateFormula(text).length === 0]);
  checks.push([
    "formula fits 1..1000 characters",
    text.length >= 1 && text.length <= 1000,
  ]);

  let failed = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
    if (!ok) failed++;
  }
  if (failed > 0) {
    console.error(`${failed} self-test(s) failed`);
    process.exit(1);
  }
  console.log(`all ${checks.length} self-tests passed`);
}
