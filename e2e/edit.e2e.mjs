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

/** WebDriver scrolls a control to the top, under the cluster tabs, which then take the click. */
async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

/**
 * Puts the cursor at the end of the first `text` line of the open editor with its search (Ctrl F). A click on the line
 * can land on another one when the layout moves between the lookup and the click, as on a slow runner (#102).
 */
async function cursorAtEndOf(text) {
  await driver.executeScript("arguments[0].focus()", await driver.findElement(By.css('section.detail .cm-content[contenteditable="true"]')));
  await driver.actions().keyDown(Key.CONTROL).sendKeys(Key.HOME, "f").keyUp(Key.CONTROL).perform();
  const field = await driver.wait(until.elementLocated(By.css('section.detail .cm-search input[name="search"]')), 10_000);
  await field.sendKeys(text, Key.ENTER, Key.ESCAPE);
  await driver.actions().sendKeys(Key.END).perform();
}

/** Waits until the open editor shows the line `text`. */
const editedLine = (text) => driver.wait(until.elementLocated(By.xpath(`//section[contains(@class, "detail")]//*[contains(@class, "cm-line") and normalize-space()="${text}"]`)), 10_000);

/**
 * Forces the apply after the dry run names `field` as owned by the kubectl that `make e2e` applies the fixtures with,
 * and waits for the dry run with force to pass.
 */
async function forceOver(field) {
  const refused = await driver.wait(until.elementLocated(By.xpath('//*[@role="alert" and contains(., "Nothing was applied.")]')), 30_000);
  assert.match(await refused.getText(), new RegExp(`Field ${field} belongs to kubectl`));
  await click(await refused.findElement(By.xpath('.//button[.="Force apply"]')));
  await driver.wait(until.elementLocated(By.xpath('//*[@role="status" and .="Accepted by the API server"]')), 30_000);
}

/** Applies from the review, and confirms the force. */
async function applyForced(detail) {
  await click(await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Apply anyway")]')));
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), /The force takes the fields you changed/);
  await dialog.findElement(By.xpath('.//button[.="Apply anyway"]')).click();
}

/** Applied, the edit ends and the detail says so. */
const applied = () => driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="status" and starts-with(., "Applied")]')), 30_000);

const ctrlEnter = () => driver.actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();

/** The replicas of the deployment, as the API server has them. */
const liveReplicas = () =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((detail) => done(detail.object.spec.replicas), (error) => done(error.message));`,
    deployment,
  );

test("editing the replicas of a deployment shows the diff, forces over kubectl, passes the dry run and applies", async () => {
  await resetLayout();
  assert.equal(await liveReplicas(), 1);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :deployment`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Deployment ${NAME}"]`)), 10_000);
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="YAML"]')), 30_000));
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//button[.="Edit"]')), 10_000));

  // The spec comes before the status, so the first such line is spec.replicas.
  await cursorAtEndOf("replicas: 1");
  await driver.actions().sendKeys(Key.BACK_SPACE, "2").perform();
  await editedLine("replicas: 2");
  await click(await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Review changes")]')));

  const live = await driver.wait(until.elementLocated(By.css('[role="textbox"][aria-label$=", on the cluster"]')), 10_000);
  const edited = await detail.findElement(By.css('[role="textbox"][aria-label$=", your version"]'));
  assert.match(await live.getText(), /replicas: 1/);
  assert.match(await edited.getText(), /replicas: 2/);
  await forceOver("spec.replicas");
  assert.equal(await liveReplicas(), 1, "the dry run stores nothing");

  await applyForced(detail);
  await applied();
  assert.equal(await liveReplicas(), 2);
});

test("Ctrl Enter reviews an edit of a ConfigMap, names the manager of the changed field, then forces it", async () => {
  const name = "e2e-edit-config";
  const config = { context, group: "", kind: "ConfigMap", namespace: "default", name };
  const liveKey = () =>
    driver.executeAsyncScript(
      `const done = arguments[arguments.length - 1];
       window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((detail) => done(detail.object.data.key), (error) => done(error.message));`,
      config,
    );
  await resetLayout();
  assert.equal(await liveKey(), "before");
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${name} :configmap`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${name}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="ConfigMap ${name}"]`)), 10_000);
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="YAML"]')), 30_000));
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//button[.="Edit"]')), 10_000));

  await cursorAtEndOf("key: before");
  await driver.actions().sendKeys(...Array(6).fill(Key.BACK_SPACE), "after").perform();
  await editedLine("key: after");
  await ctrlEnter();
  // `make e2e` creates the ConfigMap with kubectl apply, so kubectl owns the field.
  await forceOver("data.key");
  assert.equal(await liveKey(), "before", "the dry run stores nothing");

  await applyForced(detail);
  await applied();
  await click(await detail.findElement(By.xpath('.//*[@role="tab" and .="YAML"]')));
  await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[contains(@class, "cm-line") and normalize-space()="key: after"]')), 30_000);
  assert.equal(await liveKey(), "after");
  assert.ok(await detail.isDisplayed());
});
