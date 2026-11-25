// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Argo CD: `make e2e` installs it and creates the Applications e2e/fixtures/argo-applications.yaml describes, in
// `default`, which its controller leaves alone: the Sync test plays its part, so it proves that the app writes the sync operation and
// follows the status that answers it, not that Argo CD syncs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
/** The Argo CD group header, when this file expanded it: the sidebar remembers it per cluster. */
let expanded;

const GRID = '[role="grid"][aria-label="Applications"]';

before(async () => {
  driver = await startApp();
  await resetLayout();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

after(async () => {
  // The default layout shows Home, which the next e2e files expect. A failed reset must still stop the app.
  try {
    if (expanded) await click(expanded);
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

async function resetLayout() {
  await driver.wait(until.elementLocated(By.css('button[popovertarget="ws-layouts"]')), 30_000).then((button) => button.click());
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

async function click(element) {
  await driver.executeScript('arguments[0].scrollIntoView({ block: "center" })', element);
  await element.click();
}

test("lists the Argo CD Applications with the Degraded one first", async () => {
  const head = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="Argo CD"]]')),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") {
    await click(head);
    expanded = head;
  }
  const group = await driver.findElement(By.id(await head.getAttribute("aria-controls")));
  await driver.wait(until.elementIsVisible(group), 10_000);
  const kinds = await group.findElements(By.css(".ritem .tl"));
  assert.deepEqual(await Promise.all(kinds.map((kind) => kind.getAttribute("textContent"))), ["Applications", "ApplicationSets", "AppProjects"]);
  await click(await group.findElement(By.xpath('.//button[.//span[@class="tl" and .="Applications"]]')));

  // One snapshot of the rows, as the list re-renders while its watch streams.
  const rows = () =>
    driver.executeScript(
      `return [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex]')]
         .map((row) => ({ name: row.querySelector("td.name").textContent, cells: [...row.querySelectorAll("td")].map((cell) => cell.textContent) }))
         .filter((row) => ["e2e-argo-web", "e2e-argo-docs", "e2e-argo-api"].includes(row.name))`,
    );
  let shown = [];
  await driver.wait(
    async () => {
      shown = await rows();
      return shown.length === 3;
    },
    30_000,
    "the three e2e Applications listed",
  );
  assert.deepEqual(
    shown.map((row) => row.name),
    ["e2e-argo-web", "e2e-argo-docs", "e2e-argo-api"],
  );
  const [web, docs] = shown;
  const shows = (row, text) => assert.ok(row.cells.some((cell) => cell.includes(text)), `${text} in ${row.cells}`);
  for (const text of ["Degraded", "Synced", "in-cluster / web", "9c41b2e main", "Auto, self-heal"]) shows(web, text);
  shows(docs, "OutOfSync");
});

/** Runs a command of the app's Rust side, as the webview does; resolves to its result, or `{ error }`. */
const invoke = (command, args) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(done, (e) => done({ error: String(e.message ?? e) }));`,
    command,
    args,
  );

const SYNCED = { context, group: "argoproj.io", kind: "Application", namespace: "default", name: "e2e-sync-docs" };

/** Answers the sync operation as the Argo CD controller would: Synced, with the operation done and its state recorded. */
async function actAsController() {
  let object;
  await driver.wait(
    async () => {
      object = (await invoke("resource_detail", SYNCED)).object;
      return object?.operation;
    },
    30_000,
    "the sync operation set",
  );
  const { operation, ...rest } = object;
  const now = new Date().toISOString();
  rest.status.sync.status = "Synced";
  rest.status.resources = rest.status.resources.map((resource) => ({ ...resource, status: "Synced" }));
  rest.status.operationState = { operation, phase: "Succeeded", message: "successfully synced (all tasks run)", startedAt: now, finishedAt: now };
  const applied = await invoke("apply_resource", { ...SYNCED, object: rest, force: true, dryRun: false });
  assert.equal(applied?.error, undefined);
}

test("Sync turns an OutOfSync Application Synced, and its resources open their own detail", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-sync-docs :application").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "e2e-sync-docs")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Application e2e-sync-docs"]')), 10_000);
  // One read of a region's text, as the detail re-renders while it follows the operation.
  const text = (name) =>
    driver.executeScript(`return document.querySelector('section.detail[aria-label="Application e2e-sync-docs"] section[aria-label="${name}"]')?.textContent ?? ""`);
  await driver.wait(async () => /SyncOutOfSync/.test(await text("Sync")), 30_000, "the detail shows the Application OutOfSync");
  assert.match(await text("Out of sync"), /ConfigMap e2e-sync-docs-env/);

  await click(await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Application e2e-sync-docs"]//button[.="Sync" and not(@disabled)]')), 30_000));
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), /Argo CD projects and roles do not apply/);
  await click(await dialog.findElement(By.xpath('.//button[.="Sync application"]')));
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Application e2e-sync-docs"]//*[@role="status" and .="Sync requested"]')), 10_000);

  await actAsController();
  await driver.wait(async () => /SyncSynced/.test(await text("Sync")), 30_000, "the detail shows the Application Synced");
  assert.match(await text("Sync"), /OperationSucceeded: successfully synced/);
  assert.match(await text("Out of sync"), /None\./);

  await click(await detail.findElement(By.xpath('.//section[@aria-label="Resources"]//button[.="Deployment e2e-web"]')));
  await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Deployment e2e-web"]')), 10_000);
});
