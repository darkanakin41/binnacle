// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the ConfigMap that e2e/fixtures/provenance.yaml describes, as Helm labels its objects.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

after(async () => {
  // The default layout shows Home, which the next e2e files expect. A failed reset must still stop the app.
  try {
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

test("an object Helm installed shows Deployed by Helm and its release", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-helm-release :configmap").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "e2e-helm-release")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();

  const block = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="ConfigMap e2e-helm-release"] dl.prov')), 30_000);
  const text = await block.getAttribute("textContent");
  assert.match(text, /Deployed byHelm e2e-chart/);
  assert.match(text, /Medium · annotation meta\.helm\.sh\/release-name/);
  assert.match(text, /Managed byNone found/);
});
