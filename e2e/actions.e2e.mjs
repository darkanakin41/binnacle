// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Resource actions: `make e2e` creates the deployment e2e/fixtures/scale-deployment.yaml describes, with 1 replica.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const NAME = "e2e-scale-me";

before(async () => {
  driver = await startApp();
  // The first file of a run starts the app cold, which takes more than 10 s to show Home.
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

after(async () => {
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** The replicas the API holds for the deployment, read as the webview reads the detail. */
const replicas = () =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((d) => done(d.object.spec.replicas), (e) => done(String(e.message ?? e)));`,
    { context, group: "apps", kind: "Deployment", namespace: "default", name: NAME },
  );

test("scales a deployment to 0 from its detail header", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :deployment`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Deployment ${NAME}"]`)), 10_000);
  const scale = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Deployment ${NAME}"]//button[.="Scale"]`)), 30_000);
  assert.equal(await replicas(), 1);
  await scale.click();

  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Deployment in default on ${context}`));
  const input = await dialog.findElement(By.xpath('.//label[contains(., "Replicas")]//input'));
  assert.equal(await input.getAttribute("value"), "1", "the dialog starts from the current count");
  // The webview puts the caret of a number input before its digit; the arrows step the value instead.
  await input.sendKeys(Key.ARROW_DOWN);
  assert.equal(await input.getAttribute("value"), "0");
  assert.match(await dialog.getText(), /Scaling to 0 stops every pod/);
  await dialog.findElement(By.xpath('.//button[.="Scale deployment"]')).click();

  await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Deployment ${NAME}"]//*[@role="status" and .="Scaled to 0"]`)), 10_000);
  assert.equal((await driver.findElements(By.css("dialog[open]"))).length, 0);
  assert.equal(await replicas(), 0, "the API holds the new count");
  assert.ok(await detail.isDisplayed());
});
