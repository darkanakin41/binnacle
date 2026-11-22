// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Argo CD: `make e2e` installs its CRDs and creates the Applications e2e/fixtures/argo-applications.yaml describes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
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
         .filter((row) => row.name.startsWith("e2e-argo-"))`,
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
