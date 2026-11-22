// `make e2e` installs the Widget CRD of e2e/fixtures/widget-crd.yaml before the app starts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

/** Expands a sidebar group by its header text and returns the element that holds its kinds. */
async function expand(title) {
  const head = await driver.wait(
    until.elementLocated(By.xpath(`//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="${title}"]]`)),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") {
    // WebKitWebDriver does not scroll the sidebar to a header below its fold before a click.
    await driver.executeScript('arguments[0].scrollIntoView({ block: "center" })', head);
    await head.click();
  }
  const kinds = await driver.findElement(By.id(await head.getAttribute("aria-controls")));
  await driver.wait(until.elementIsVisible(kinds), 10_000);
  return kinds;
}

test("lists a custom resource under its API group", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await expand("Custom resources");
  const group = await expand("e2e.binnacle.dev");
  const kinds = await group.findElements(By.css(".ritem .tl"));
  assert.deepEqual(await Promise.all(kinds.map((kind) => kind.getAttribute("textContent"))), ["Widgets"]);
});
