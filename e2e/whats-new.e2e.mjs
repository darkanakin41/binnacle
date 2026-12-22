// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const config = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "com.binnacle.desktop");
const settings = join(config, "settings.json");
const lastSeen = () => JSON.parse(readFileSync(settings, "utf8")).lastSeenVersion;
const tab = (title) => By.xpath(`//span[@class="ws-tab" and normalize-space()="${title}"]`);
const close = (title) => driver.findElement(By.xpath(`//span[@class="ws-tab" and normalize-space()="${title}"]/span[contains(@class, "ws-tab-close")]`)).click();

test("opens What's new on the first launch after an update, and not on the next one", async () => {
  mkdirSync(config, { recursive: true });
  // Keeps what earlier e2e files saved there, such as the update check setting.
  const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, "utf8")) : {};
  writeFileSync(settings, JSON.stringify({ ...saved, lastSeenVersion: "0.0.1" }));
  driver = await startApp();
  await driver.wait(until.elementLocated(By.xpath('//h1[.="What\'s new"]')), 10_000);
  await driver.wait(() => lastSeen() !== "0.0.1", 10_000, "the running version saved as seen");

  await driver.findElement(By.xpath('//button[.="Full changelog"]')).click();
  await driver.wait(until.elementLocated(By.xpath('//h2[starts-with(., "Version 0.6.0")]')), 10_000);
  await close("Changelog");
  await close("What's new");
  // Stopping the app before the layout save lands would restore the tab, not open it again.
  const layouts = join(config, "layouts.json");
  await driver.wait(() => !readFileSync(layouts, "utf8").includes("whats-new"), 10_000, "closed tab saved");

  await stopApp(driver);
  driver = await startApp();
  await driver.wait(until.elementLocated(By.css("li.hcard")), 10_000);
  // The pane would open as soon as the app reads the last version seen, right after its start.
  await driver.sleep(2_000);
  assert.equal((await driver.findElements(tab("What's new"))).length, 0);
});
