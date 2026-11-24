// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The single keys of a list and a detail, and the pane keys. `make e2e` creates the pod e2e/fixtures/crashloop-pod.yaml describes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(async () => {
  await resetLayout();
  await stopApp(driver);
});

const panes = (count) => async () => (await driver.findElements(By.css(".dv-groupview"))).length === count;

async function resetLayout() {
  const chip = await driver.findElement(By.css('button[popovertarget="ws-layouts"]'));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", chip);
  await chip.click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(panes(1), 10_000, "one pane after the reset");
}

const press = (...keys) => driver.actions().sendKeys(...keys).perform();
const pressCtrl = (key) => driver.actions().keyDown(Key.CONTROL).sendKeys(key).keyUp(Key.CONTROL).perform();
const focused = () => driver.switchTo().activeElement();
const region = () => driver.executeScript('return document.activeElement.closest("[data-region]")?.dataset.region ?? null');
const rowIndex = async () => (await focused()).getAttribute("aria-rowindex");
const FILTER = '//input[@aria-label="Filter Pods"]';

test("moves through a list with j and k, and filters it with /", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
  const pods = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", pods);
  await pods.click();
  await driver.wait(until.elementLocated(By.css('[role="grid"][aria-label="Pods"] tr[aria-rowindex="3"]')), 30_000);
  for (let i = 0; i < 10 && (await region()) !== "list"; i++) await press(Key.F6);
  assert.equal(await region(), "list");
  assert.equal(await rowIndex(), "2", "the first row has the focus");

  await press("j");
  assert.equal(await rowIndex(), "3");
  await press("k");
  assert.equal(await rowIndex(), "2");

  await press("/");
  assert.equal(await (await focused()).getAttribute("aria-label"), "Filter Pods");
  // Typed in the filter, j and k are letters of the filter, not moves.
  await press("e2e-crashloop");
  assert.equal(await driver.findElement(By.xpath(FILTER)).getAttribute("value"), "e2e-crashloop");
  await driver.wait(
    async () => (await driver.findElements(By.css('[role="grid"][aria-label="Pods"] tr[aria-rowindex]:not([aria-rowindex="1"])'))).length === 1,
    30_000,
    "only the crash-looping pod",
  );
});

test("opens the Logs tab of a pod with l", async () => {
  // Back on the rows; Esc in the filter would clear it.
  await press(Key.F6);
  assert.equal(await region(), "list");
  await press(Key.ENTER);
  await driver.wait(panes(2), 10_000, "the detail opens beside the list");
  await driver.wait(until.elementLocated(By.css('section[aria-label="Pod e2e-crashloop"] .dbody')), 30_000, "the detail loaded");
  await press(Key.F6);
  assert.equal(await region(), "detail");
  await press("l");
  const tab = await driver.findElement(By.xpath('//section[@aria-label="Pod e2e-crashloop"]//*[@role="tab" and .="Logs"]'));
  await driver.wait(async () => (await tab.getAttribute("aria-selected")) === "true", 10_000, "the Logs tab selected");
});

test("closes the detail and clears the filter with Esc on the list, then splits with Ctrl \\", async () => {
  await press(Key.ESCAPE);
  assert.equal(await region(), "list");
  await press(Key.ESCAPE);
  await driver.wait(panes(1), 10_000, "the detail closed");
  await driver.wait(async () => (await driver.findElement(By.xpath(FILTER)).getAttribute("value")) === "", 10_000, "the filter cleared");

  await pressCtrl("\\");
  await driver.wait(panes(2), 10_000, "two panes after Ctrl \\");
});
