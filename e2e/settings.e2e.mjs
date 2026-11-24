// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const tab = (title) => By.xpath(`//span[@class="ws-tab" and normalize-space()="${title}"]`);
const sections = By.css('nav[aria-label="Settings sections"]');
const openSettings = () => driver.actions().keyDown(Key.CONTROL).sendKeys(",").keyUp(Key.CONTROL).perform();

test("opens Settings as a workspace tab, and shows the open one again rather than a second", async () => {
  driver = await startApp();
  await driver.wait(until.elementLocated(tab("Home")), 10_000);
  await openSettings();
  await driver.wait(until.elementLocated(sections), 10_000);

  await driver.findElement(tab("Home")).click();
  await driver.wait(async () => (await driver.findElements(sections)).length === 0, 10_000, "Home replaces the settings in the pane");
  await openSettings();
  await driver.wait(until.elementLocated(sections), 10_000);
  assert.equal((await driver.findElements(tab("Settings"))).length, 1);
  await closeSettings(driver);
});

test("lists General, Appearance, the clusters and Keyboard, whose page shows the keys", async () => {
  await openSettings();
  const nav = await driver.wait(until.elementLocated(sections), 10_000);
  const items = await driver.executeScript("return [...arguments[0].querySelectorAll('button')].map((item) => item.textContent)", nav);
  assert.deepEqual([items[0], items[1], items.at(-1)], ["General", "Appearance", "Keyboard"]);
  assert.ok(items.includes(process.env.E2E_CONTEXT), items.join(", "));

  await nav.findElement(By.xpath('.//button[.="Keyboard"]')).click();
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Anywhere"]//*[.="Open settings"]')), 10_000);
  await closeSettings(driver);
});
