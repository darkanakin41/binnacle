// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The production guard: `make e2e` creates the pod e2e/fixtures/delete-pod.yaml describes, and the last test deletes it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const POD = "e2e-delete-me";
const pod = { context, group: "", kind: "Pod", namespace: "default", name: POD };

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The next e2e files expect the cluster marked by its name, writable, and the default layout.
after(async () => {
  await safety({ environment: "By context name", readOnly: false }).catch(() => {});
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

// Calls a Tauri command as the webview does: "ok", or the message of the error it returned.
const invoke = (command, args) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(() => done("ok"), (error) => done(error.message ?? String(error)));`,
    command,
    args,
  );

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** Sets the environment and read-only mode of the cluster in Settings > Clusters, then closes the settings. */
async function safety({ environment, readOnly }) {
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${context}"]`)).click();
  const radio = await driver.wait(
    until.elementLocated(By.xpath(`//*[@role="radiogroup" and @aria-label="Environment"]//label[normalize-space()="${environment}"]`)),
    10_000,
  );
  await radio.click();
  const checkbox = await driver.findElement(By.xpath('//label[normalize-space()="Read-only"]/input'));
  if ((await checkbox.isSelected()) !== readOnly) await checkbox.click();
  await driver.findElement(By.css(".settings-toggle")).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 10_000);
}

/** Opens the pod from the palette in a fresh layout and waits until its detail has loaded. */
async function openPod() {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${POD} :pod`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${POD}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Pod ${POD}"]`)), 10_000);
  await driver.wait(async () => /default/.test(await detail.getText()), 30_000, "the pod detail loaded");
  return detail;
}

test("read-only mode hides Delete, and the app refuses a delete anyway", async () => {
  await safety({ environment: "Production", readOnly: true });
  const detail = await openPod();
  assert.equal((await detail.findElements(By.xpath('.//button[.="Delete"]'))).length, 0);
  // The settings save on their own, so the refusal is awaited rather than expected at once.
  let answer = "";
  await driver.wait(async () => /read-only/.test((answer = await invoke("delete_resource", pod))), 10_000).catch(() => {});
  assert.match(answer, /read-only mode/);
  assert.equal(await invoke("resource_detail", pod), "ok");
});

test("on a production cluster, deleting a pod needs its name typed; Cancel keeps the pod", async () => {
  await safety({ environment: "Production", readOnly: false });
  const detail = await openPod();
  await (await driver.wait(async () => (await detail.findElements(By.xpath('.//button[.="Delete"]')))[0], 10_000, "Delete shown")).click();

  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Pod in default on ${context}`));
  const confirm = await dialog.findElement(By.xpath('.//button[.="Delete pod"]'));
  assert.equal(await confirm.isEnabled(), false);
  const name = await dialog.findElement(By.xpath(`.//label[normalize-space()="Type ${POD} to confirm"]/following::input[1]`));
  await name.sendKeys("e2e-delete");
  assert.equal(await confirm.isEnabled(), false, "a part of the name does not enable Delete");

  await dialog.findElement(By.xpath('.//button[.="Cancel"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css("dialog[open]"))).length === 0, 10_000, "the dialog closed");
  assert.equal(await invoke("resource_detail", pod), "ok", "the pod is still there after Cancel");
});

test("on a production cluster, typing the pod name and confirming deletes the pod", async () => {
  await safety({ environment: "Production", readOnly: false });
  const detail = await openPod();
  // Delete shows once the access review of the delete answered.
  await (await driver.wait(async () => (await detail.findElements(By.xpath('.//button[.="Delete"]')))[0], 10_000, "Delete shown")).click();
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  await dialog.findElement(By.xpath(`.//label[normalize-space()="Type ${POD} to confirm"]/following::input[1]`)).sendKeys(POD);
  const confirm = await dialog.findElement(By.xpath('.//button[.="Delete pod"]'));
  assert.equal(await confirm.isEnabled(), true);
  await confirm.click();

  await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Pod ${POD}"]//*[@role="status" and .="Deleted"]`)), 10_000);
  let answer = "";
  await driver.wait(async () => /not found/.test((answer = await invoke("resource_detail", pod))), 30_000).catch(() => {});
  assert.match(answer, /not found/, "the API no longer has the pod");
});
