// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

test("lists the kubeconfig contexts", async () => {
  const list = await driver.wait(until.elementLocated(By.css('ul[aria-label="Clusters"] li')), 10_000);
  await driver.wait(until.elementIsVisible(list), 10_000);
  const names = await driver.findElements(By.css('ul[aria-label="Clusters"] .cluster-name'));
  assert.deepEqual(await Promise.all(names.map((name) => name.getText())), [process.env.E2E_CONTEXT]);
});
