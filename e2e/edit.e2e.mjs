// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The YAML edit: `make e2e` creates the deployment e2e/fixtures/edit-deployment.yaml describes with 1 replica.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const NAME = "e2e-edit-me";
const deployment = { context, group: "apps", kind: "Deployment", namespace: "default", name: NAME };

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The next e2e files expect the default layout.
after(async () => {
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** The replicas of the deployment, as the API server has them. */
const liveReplicas = () =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((detail) => done(detail.object.spec.replicas), (error) => done(error.message));`,
    deployment,
  );

test("editing the replicas of a deployment shows the diff, passes the dry run and applies", async () => {
  await resetLayout();
  assert.equal(await liveReplicas(), 1);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :deployment`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Deployment ${NAME}"]`)), 10_000);
  await (await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="YAML"]')), 30_000)).click();
  await (await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//button[.="Edit"]')), 10_000)).click();

  // The spec comes before the status, so the first such line is spec.replicas.
  const line = await driver.wait(until.elementLocated(By.xpath('(//*[contains(@class, "cm-line") and normalize-space()="replicas: 1"])[1]')), 10_000);
  await line.click();
  await driver.actions().sendKeys(Key.END, Key.BACK_SPACE, "2").perform();
  await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Review changes")]')).click();

  const live = await driver.wait(until.elementLocated(By.css('[role="textbox"][aria-label$=", on the cluster"]')), 10_000);
  const edited = await detail.findElement(By.css('[role="textbox"][aria-label$=", your version"]'));
  assert.match(await live.getText(), /replicas: 1/);
  assert.match(await edited.getText(), /replicas: 2/);
  await driver.wait(until.elementLocated(By.xpath('//*[@role="status" and .="Server dry run passed"]')), 30_000);
  assert.equal(await liveReplicas(), 1, "the dry run stores nothing");

  await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Apply")]')).click();
  // Applied, the YAML is read-only again and shows the stored object.
  await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//button[.="Edit"]')), 30_000);
  assert.equal(await liveReplicas(), 2);
});
