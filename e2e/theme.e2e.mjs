// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const scheme = () => driver.executeScript("return document.documentElement.dataset.scheme");

test("keeps the chosen theme across restarts", async () => {
  driver = await startApp();
  const open = await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000);
  await open.click();
  await driver.findElement(By.xpath('//*[@role="radio"][contains(., "Beacon light")]')).click();
  assert.equal(await scheme(), "beacon-light");
  await closeSettings(driver);

  await stopApp(driver);
  driver = await startApp();
  await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000);
  assert.equal(await scheme(), "beacon-light");
});
