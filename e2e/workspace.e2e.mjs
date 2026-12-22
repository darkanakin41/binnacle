// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const saved = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "com.binnacle.desktop", "layouts.json");
const panes = (count) => async () => (await driver.findElements(By.css(".dv-groupview"))).length === count;

async function connect() {
  await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
}

test("restores a split layout after a restart", async () => {
  driver = await startApp();
  await connect();
  const layout = await driver.wait(until.elementLocated(By.css('button[popovertarget="ws-layouts"]')), 10_000);
  // Start from one pane whatever an earlier run saved.
  await layout.click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(panes(1), 10_000, "one pane after the reset");

  await driver.findElement(By.css('button[aria-label="Split right"]')).click();
  await driver.wait(panes(2), 10_000, "two panes after the split");
  // Stopping the app before the save lands would test nothing.
  await driver.wait(() => existsSync(saved) && readFileSync(saved, "utf8").includes('"kind:/Overview-2"'), 10_000, "split saved");

  await stopApp(driver);
  driver = await startApp();
  await connect();
  await driver.wait(until.elementLocated(By.css(".dv-groupview")), 10_000);
  await driver.wait(panes(2), 10_000, "two panes after the restart");
});
