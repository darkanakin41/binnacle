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
