// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The menu of a list row: `make e2e` creates the pod e2e/fixtures/delete-pod.yaml describes, and the test deletes it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const POD = "e2e-menu-delete-me";
const DETAIL = `//section[@aria-label="Pod ${POD}"]`;
const MENU = `//*[@role="menu" and @aria-label="Actions of pod/${POD}"]`;

before(async () => {
  driver = await startApp();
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

const detail = (pod) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then(() => done("ok"), (e) => done(String(e.message ?? e)));`,
    { context, group: "", kind: "Pod", namespace: "default", name: pod },
  );

/** Runs the item `label` of the menu once it is enabled; the header fills it in as the detail loads. */
async function choose(label) {
  const item = await driver.wait(until.elementLocated(By.xpath(`${MENU}//*[@role="menuitem" and normalize-space()="${label}" and not(@aria-disabled)]`)), 30_000);
  await item.click();
}

test("right-click on a pod row opens its Logs, then deletes it after the confirmation", async () => {
  await resetLayout();
  await (await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000)).click();
  await (await driver.wait(until.elementLocated(By.css('input[aria-label="Filter Pods"]')), 10_000)).sendKeys(POD);
  const cell = await driver.wait(until.elementLocated(By.xpath(`//*[@role="grid" and @aria-label="Pods"]//td[.="${POD}"]`)), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);

  await driver.actions().contextClick(cell).perform();
  await driver.wait(until.elementLocated(By.xpath(MENU)), 10_000);
  await choose("Logs");
  await driver.wait(until.elementLocated(By.xpath(`${DETAIL}//*[@role="tab" and .="Logs" and @aria-selected="true"]`)), 10_000);
  assert.equal((await driver.findElements(By.xpath(MENU))).length, 0, "the menu closed");

  // Shift F10 opens the menu of the focused row.
  await driver.executeScript("arguments[0].closest('tr').focus()", cell);
  await driver.actions().keyDown(Key.SHIFT).sendKeys(Key.F10).keyUp(Key.SHIFT).perform();
  await driver.wait(until.elementLocated(By.xpath(MENU)), 10_000);
  await choose("Delete");
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Delete pod ${POD}\\?`));
  // A production cluster asks for the name.
  for (const input of await dialog.findElements(By.xpath(`.//label[normalize-space()="Type ${POD} to confirm"]/following::input[1]`))) await input.sendKeys(POD);
  await dialog.findElement(By.xpath('.//button[.="Delete pod"]')).click();
  await driver.wait(until.elementLocated(By.xpath(`${DETAIL}//*[@role="status" and .="Deleted"]`)), 10_000);
  let answer = "";
  await driver.wait(async () => /not found/.test((answer = await detail(POD))), 30_000).catch(() => {});
  assert.match(answer, /not found/, "the API no longer has the pod");
});
