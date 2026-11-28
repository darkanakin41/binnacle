// Not named *.test.mjs, so Vitest leaves it to `make e2e`. The e2e app is a debug build, which never checks for updates.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const toggle = By.xpath('//label[normalize-space()="Check for updates"]/input');

async function openGeneral() {
  await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000).click();
  await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Settings sections"]//button[.="General"]')), 10_000).click();
  return driver.wait(until.elementLocated(toggle), 10_000);
}

test("keeps Check for updates off across restarts once turned off", async () => {
  driver = await startApp();
  const box = await openGeneral();
  assert.equal(await box.isSelected(), true, "on by default");
  await box.click();
  await closeSettings(driver);

  await stopApp(driver);
  driver = await startApp();
  const again = await openGeneral();
  assert.equal(await again.isSelected(), false);
  // Back on, so the other e2e files start from the default.
  await again.click();
  await closeSettings(driver);
});

test("the palette checks for updates and the status bar says why it could not", async () => {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("> check for updates", Key.ENTER).perform();
  const notice = await driver.wait(until.elementLocated(By.css('.statusbar [role="status"]')), 10_000);
  assert.match(await notice.getText(), /Update failed: Debug builds do not check for updates/);
  await notice.findElement(By.xpath('.//button[.="Dismiss"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css('.statusbar [role="status"]'))).length === 0, 10_000);
});

test("the status bar shows the version, opens the changelog from it, and checks for updates", async () => {
  // Debug builds report the version of src-tauri/tauri.conf.json.
  await driver.wait(until.elementLocated(By.xpath('//footer[@class="statusbar"]//button[.="v0.1.0" and @aria-label="Binnacle v0.1.0, show the changelog"]')), 10_000).click();
  await driver.wait(until.elementLocated(By.xpath('//span[@class="ws-tab" and normalize-space()="Changelog"]')), 10_000);
  await driver.findElement(By.xpath('//span[@class="ws-tab" and normalize-space()="Changelog"]/span[contains(@class, "ws-tab-close")]')).click();

  await driver.findElement(By.xpath('//footer[@class="statusbar"]//button[.="Check for updates"]')).click();
  const notice = await driver.wait(until.elementLocated(By.css('.statusbar [role="status"]')), 10_000);
  assert.match(await notice.getText(), /Update failed: Debug builds do not check for updates/);
  await notice.findElement(By.xpath('.//button[.="Dismiss"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css('.statusbar [role="status"]'))).length === 0, 10_000);
});
