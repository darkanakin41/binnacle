// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/unhealthy-pod.yaml describes, whose kubelet reports Warning events.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

const GRID = '[role="grid"][aria-label="Events"]';

// The default layout shows Home, which the next e2e files expect; this test leaves its tabs open otherwise.
async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

test("a failing pod's warning event opens the pod", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  // Start from one pane whatever an earlier run saved, so no earlier tab covers the list.
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
  const head = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="Cluster"]]')),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  await driver.findElement(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Events"]]')).click();

  await driver.findElement(By.xpath('//button[.="Warnings"]')).click();
  const cell = await driver.wait(until.elementLocated(By.xpath(`//*[@role="grid" and @aria-label="Events"]//td[.="pod/e2e-unhealthy"]`)), 60_000);
  const types = await driver.executeScript(
    `return [...document.querySelectorAll('${GRID} thead th')].findIndex((th) => th.textContent === "Type") + 1`,
  );
  const shown = await driver.executeScript(
    `return [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex] td:nth-child(${types})')].map((td) => td.textContent)`,
  );
  assert.ok(shown.length > 0 && shown.every((type) => type === "Warning"), `only warnings: ${shown}`);

  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const detail = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Pod e2e-unhealthy"]')), 10_000);
  await driver.wait(async () => /default/.test(await detail.getText()), 30_000, "the pod detail loaded");
  await resetLayout();
});
