import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the Object Studio application shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<html[^>]+lang="zh-CN"/i);
  assert.match(html, /<title>Object Studio/i);
  assert.match(html, /Object Studio/);
  assert.match(html, /Three\.js/i);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
});

test("ships the validated 200-model household catalog and GLB artifacts", async () => {
  const [catalogSource, inventorySource, validationSource, glb, page, layout, packageJson] =
    await Promise.all([
      readFile(new URL("../public/models/catalog.json", import.meta.url), "utf8"),
      readFile(new URL("../../designs/household-200/inventory.json", import.meta.url), "utf8"),
      readFile(
        new URL("../public/models/pocket-lamp.validation.json", import.meta.url),
        "utf8",
      ),
      readFile(new URL("../public/models/pocket-lamp.glb", import.meta.url)),
      readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
      readFile(new URL("../package.json", import.meta.url), "utf8"),
    ]);

  const catalog = JSON.parse(catalogSource);
  const inventory = JSON.parse(inventorySource);
  const validation = JSON.parse(validationSource);

  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.models.length, 201);
  const pocketLamp = catalog.models.find((model) => model.id === "pocket-lamp");
  assert.ok(pocketLamp);
  assert.equal(pocketLamp.url, "/models/pocket-lamp.glb");
  const household = catalog.models.filter((model) => model.metadata?.tags?.includes("household-200"));
  assert.equal(household.length, 200);
  assert.deepEqual(
    household.map((model) => model.id).sort(),
    inventory.items.map((item) => item.id).sort(),
  );
  const roomCounts = Object.groupBy(household, (model) => model.metadata.room);
  for (const room of inventory.rooms) assert.equal(roomCounts[room.id]?.length, 20);
  assert.equal(validation.passed, true);
  assert.equal(glb.subarray(0, 4).toString("ascii"), "glTF");
  assert.ok(glb.byteLength > 100_000);

  assert.match(page, /StudioClient/);
  assert.match(layout, /Object Studio/);
  assert.match(layout, /\/og-interactions\.png/);
  assert.match(layout, /x-forwarded-host/);
  assert.match(packageJson, /"three": "0\.180\.0"/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await Promise.all([
    access(new URL("../public/models/pocket-lamp-blueprint.svg", import.meta.url)),
    access(new URL("../public/models/pocket-lamp.manifest.json", import.meta.url)),
    access(new URL("../public/favicon.svg", import.meta.url)),
    access(new URL("../public/objectstudio-social-card.png", import.meta.url)),
    access(new URL("../public/og-interactions.png", import.meta.url)),
    ...household.flatMap((model) => [
      access(new URL(`../public${model.url}`, import.meta.url)),
      access(new URL(`../public${model.manifestUrl}`, import.meta.url)),
      access(new URL(`../public${model.validationUrl}`, import.meta.url)),
      access(new URL(`../public${model.blueprintUrl}`, import.meta.url)),
    ]),
  ]);
});

test("wires edit and presentation modes into the Three.js runtime", async () => {
  const [studio, interactions, styles] = await Promise.all([
    readFile(new URL("../app/StudioClient.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/presentationInteractions.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(studio, /EffectComposer/);
  assert.match(studio, /OutlinePass/);
  assert.match(studio, /ROOM_PORTAL_TARGETS/);
  assert.match(studio, /switchStudioMode\("present"\)/);
  assert.match(studio, /退出到远距离视角/);
  assert.match(studio, /自动导览/);
  assert.match(studio, /distance > 5/);
  assert.match(interactions, /canEditScene: false/);
  assert.match(interactions, /highlightOnHover: true/);
  assert.match(styles, /\.presentation-mode \.toolbar/);
  assert.match(styles, /\.portal-tooltip/);
  assert.match(styles, /\.house-nav-button-active/);
});
