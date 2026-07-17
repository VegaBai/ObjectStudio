import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import * as THREE from "three";

async function importCameraOcclusion() {
  const source = await readFile(
    new URL("../app/cameraOcclusion.ts", import.meta.url),
    "utf8",
  );
  const threeUrl = new URL("../node_modules/three/build/three.module.js", import.meta.url).href;
  const javascript = stripTypeScriptTypes(source, { mode: "strip" }).replace(
    'import * as THREE from "three";',
    `import * as THREE from ${JSON.stringify(threeUrl)};`,
  );
  const dataUrl = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
  return import(dataUrl);
}

const cutaway = await importCameraOcclusion();
const {
  AutoCutawayController,
  createAabbSamplePoints,
  createAutoCutawayController,
  intersectSegmentAabb,
  selectCutawayCandidateIds,
} = cutaway;

test("intersects finite camera-to-target segments with normalised AABBs", () => {
  assert.deepEqual(
    intersectSegmentAabb(
      [0, 0, 0],
      [10, 0, 0],
      { min: [3, 1, 1], max: [2, -1, -1] },
    ),
    { entry: 0.2, exit: 0.3 },
  );
  assert.equal(
    intersectSegmentAabb(
      [0, 0, 0],
      [10, 0, 0],
      { min: [2, 2, -1], max: [3, 3, 1] },
    ),
    null,
  );
  assert.equal(
    intersectSegmentAabb(
      [0, 0, 0],
      [1, 0, 0],
      { min: [2, -1, -1], max: [3, 1, 1] },
    ),
    null,
  );
});

test("samples the target centre and corners without duplicate point samples", () => {
  const volumeSamples = createAabbSamplePoints({
    min: [-1, 0, -2],
    max: [1, 2, 2],
  });
  assert.equal(volumeSamples.length, 9);
  assert.deepEqual(volumeSamples[0], [0, 1, 0]);

  const pointSamples = createAabbSamplePoints({
    min: [2, 3, 4],
    max: [2, 3, 4],
  });
  assert.deepEqual(pointSamples, [[2, 3, 4]]);
});

test("selects walls before samples and gates roof cutaways", () => {
  const candidates = [
    {
      id: "front-wall",
      kind: "wall",
      bounds: { min: [2, -2, -2], max: [2.2, 2, 2] },
    },
    {
      id: "behind-target",
      kind: "wall",
      bounds: { min: [7, -2, -2], max: [7.2, 2, 2] },
    },
    {
      id: "roof",
      kind: "roof",
      bounds: { min: [3, -2, -2], max: [3.2, 2, 2] },
    },
  ];
  const input = {
    camera: [0, 0, 0],
    samples: [[5, 0, 0]],
    candidates,
    targetIndoors: false,
    cameraAboveTarget: false,
  };

  assert.deepEqual(selectCutawayCandidateIds(input), ["front-wall"]);
  assert.deepEqual(
    selectCutawayCandidateIds({ ...input, targetIndoors: true }),
    ["front-wall", "roof"],
  );
  assert.deepEqual(
    selectCutawayCandidateIds({ ...input, cameraAboveTarget: true }),
    ["front-wall", "roof"],
  );
});

test("controller fades with isolated material clones and restores exact state", () => {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 0);
  camera.updateMatrixWorld(true);

  const sharedMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3, 3), sharedMaterial);
  wall.position.x = 2;
  wall.castShadow = true;
  wall.userData.structureKind = "wall";
  wall.updateMatrixWorld(true);
  const peer = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), sharedMaterial);

  const controller = createAutoCutawayController({
    camera,
    target: new THREE.Vector3(5, 0, 0),
    structures: [wall],
    wallOpacity: 0.2,
    targetPadding: 0,
  });
  assert.equal(controller instanceof AutoCutawayController, true);

  assert.deepEqual(controller.update(), [wall]);
  assert.equal(controller.isCutaway(wall), true);
  assert.notEqual(wall.material, sharedMaterial);
  assert.equal(wall.material.opacity, 0.2);
  assert.equal(wall.material.transparent, true);
  assert.equal(wall.material.depthWrite, false);
  assert.equal(wall.castShadow, false);
  assert.equal(sharedMaterial.opacity, 1);
  assert.equal(sharedMaterial.transparent, false);
  assert.equal(peer.material, sharedMaterial);

  controller.restore();
  assert.equal(controller.isCutaway(wall), false);
  assert.equal(wall.material, sharedMaterial);
  assert.equal(wall.visible, true);
  assert.equal(wall.castShadow, true);

  controller.update();
  controller.setEnabled(false);
  assert.equal(wall.material, sharedMaterial);
  assert.equal(wall.castShadow, true);
  assert.deepEqual(controller.update(), []);

  controller.setEnabled(true).update();
  controller.dispose();
  assert.equal(wall.material, sharedMaterial);
  assert.equal(wall.visible, true);
  assert.deepEqual(controller.update(), []);

  wall.geometry.dispose();
  peer.geometry.dispose();
  sharedMaterial.dispose();
});

test("controller hides crossed roofs only for indoor or elevated views", () => {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 5, 0);
  camera.updateMatrixWorld(true);
  const material = new THREE.MeshStandardMaterial();
  const roof = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 4), material);
  roof.position.y = 2;
  roof.userData.structureKind = "roof";
  roof.updateMatrixWorld(true);

  const controller = new AutoCutawayController({
    camera,
    target: new THREE.Vector3(0, 0, 0),
    structures: [roof],
    roofOpacity: 0,
    targetPadding: 0,
    targetIndoors: false,
    cameraAboveMargin: 0.1,
  });
  assert.deepEqual(controller.update(), [roof]);
  assert.equal(roof.visible, false);

  camera.position.y = 1;
  camera.updateMatrixWorld(true);
  assert.deepEqual(controller.update(), []);
  assert.equal(roof.visible, true);

  controller.dispose();
  roof.geometry.dispose();
  material.dispose();
});
