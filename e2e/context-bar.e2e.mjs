// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The context bar on the k3d cluster: kube-system runs coredns, and the e2e fixtures run in default.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const LAYOUT = "e2e-context";

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
});

after(async () => {
  try {
    await chooseLayout("Default");
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

const GRID = '[role="grid"][aria-label="Pods"]';
const names = () =>
  driver.executeScript(`return [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex] td.name')].map((cell) => cell.textContent)`);
const panes = (count) => async () => (await driver.findElements(By.css(".dv-groupview"))).length === count;

async function shown(id) {
  const menu = await driver.findElement(By.id(id));
  return driver.wait(until.elementIsVisible(menu), 5_000, `${id} open`);
}

async function openLayouts() {
  const chip = await driver.wait(until.elementLocated(By.css('button[popovertarget="ws-layouts"]')), 10_000);
  await chip.click();
  return shown("ws-layouts");
}

async function resetLayout() {
  await openLayouts();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(panes(1), 10_000, "one pane after the reset");
}

async function chooseLayout(name) {
  const menu = await openLayouts();
  await menu.findElement(By.xpath(`.//button[.//span[@class="t" and .="${name}"]]`)).click();
  await driver.wait(until.elementLocated(By.xpath(`//button[@popovertarget="ws-layouts"]//b[.="${name}"]`)), 5_000);
}

async function chooseNamespace(name) {
  await driver.findElement(By.css('button[popovertarget="ctx-namespaces"]')).click();
  const filter = await driver.wait(until.elementLocated(By.css('#ctx-namespaces input[aria-label="Filter namespaces"]')), 5_000);
  // The list of namespaces comes in after the picker opened.
  await driver.wait(until.elementLocated(By.xpath(`//*[@id="ctx-namespaces"]//button[.//span[.="${name}"]]`)), 10_000);
  await filter.sendKeys(name, Key.ENTER);
  await driver.wait(until.elementLocated(By.xpath(`//button[@popovertarget="ctx-namespaces"]/b[.="${name}"]`)), 5_000);
}

test("shows the pods of the namespace picked in the context bar only", async () => {
  const pods = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000);
  await pods.click();
  await driver.wait(async () => {
    const shown = await names();
    return shown.some((name) => name.startsWith("coredns-")) && shown.some((name) => name.startsWith("e2e-"));
  }, 30_000, "the pods of every namespace");

  await chooseNamespace("kube-system");
  await driver.wait(async () => {
    const shown = await names();
    return shown.some((name) => name.startsWith("coredns-")) && !shown.some((name) => name.startsWith("e2e-"));
  }, 30_000, "the pods of kube-system only");

  await chooseNamespace("default");
  await driver.wait(async () => {
    const shown = await names();
    return shown.some((name) => name.startsWith("e2e-")) && !shown.some((name) => name.startsWith("coredns-"));
  }, 30_000, "the pods of default only");

  const live = await driver.findElement(By.css('.ctx [role="status"]'));
  await driver.wait(async () => /^Live · \d+ watch(es)? · \d+ objects?/.test(await live.getText()), 10_000, "the live status");
});

test("switches between saved layouts from the context bar", async () => {
  const menu = await openLayouts();
  const saved = await menu.findElements(By.xpath(`.//button[.//span[@class="t" and .="${LAYOUT}"]]`));
  if (saved.length === 0) {
    await menu.findElement(By.xpath('.//button[normalize-space()="Save current layout as..."]')).click();
    await menu.findElement(By.css('input[aria-label="Layout name"]')).sendKeys(LAYOUT, Key.ENTER);
  } else {
    await saved[0].click();
  }
  await driver.wait(until.elementLocated(By.xpath(`//button[@popovertarget="ws-layouts"]//b[.="${LAYOUT}"]`)), 5_000);
  await resetLayout();
  const split = await driver.findElement(By.css('button[aria-label="Split right"]'));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", split);
  await split.click();
  await driver.wait(panes(2), 10_000, "two panes in the saved layout");

  await chooseLayout("Default");
  await resetLayout();

  // Ctrl Shift L opens the picker from the keyboard.
  await driver.actions().keyDown(Key.CONTROL).keyDown(Key.SHIFT).sendKeys("l").keyUp(Key.SHIFT).keyUp(Key.CONTROL).perform();
  const opened = await shown("ws-layouts");
  await opened.findElement(By.xpath(`.//button[.//span[@class="t" and .="${LAYOUT}"]]`)).click();
  await driver.wait(panes(2), 10_000, "the saved layout back with its two panes");
  assert.ok(await driver.findElement(By.xpath(`//button[@popovertarget="ws-layouts"]//b[.="${LAYOUT}"]`)).isDisplayed());
});
