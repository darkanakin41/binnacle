// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The first e2e file to run, so the app starts with no snapshot: each `make e2e` container has its own config dir.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const card = () => driver.wait(until.elementLocated(By.css("li.hcard")), 10_000);
const text = async (selector) => (await (await card()).findElement(By.css(selector))).getText();

test("lists the k3d cluster on Home and opens it", async () => {
  driver = await startApp();
  await driver.wait(until.elementIsVisible(await card()), 10_000);
  const names = await driver.findElements(By.css("li.hcard .cluster-name"));
  assert.deepEqual(await Promise.all(names.map((name) => name.getText())), [process.env.E2E_CONTEXT]);
  assert.equal(await text(".hc-state"), "Never connected");

  await (await card()).findElement(By.xpath('.//button[.="Connect"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  assert.match(await text(".hc-state"), /^Reachable · \d+ ms$/);
  assert.match(await text(".hc-snap"), /k3s v1\.\d+/);
});

test("shows the saved snapshot after a restart and probes the cluster", async () => {
  await stopApp(driver);
  driver = await startApp();
  await driver.wait(async () => /^Reachable · \d+ ms$/.test(await text(".hc-state")), 30_000, "probe answered");
  assert.match(await text(".hc-foot"), /^Snapshot as of (just now|\d+ min ago), version and nodes live/);
  assert.match(await text(".hc-snap"), /Namespaces\s*\d+/);
});
