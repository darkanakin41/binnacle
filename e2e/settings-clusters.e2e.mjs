// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const context = process.env.E2E_CONTEXT;
// Home is found by its label only, as its markup changes with the home screen. The names come from two loads at
// start-up, so Home is read until it shows the expected one.
async function assertHome(shown, hidden) {
  let text = "";
  await driver
    .wait(async () => {
      const [home] = await driver.findElements(By.css('[aria-label="Clusters"]'));
      text = home ? await home.getText() : "";
      return text.includes(shown) && !(hidden && text.includes(hidden));
    }, 10_000)
    .catch(() => {});
  assert.ok(text.includes(shown), `Home shows ${shown}: ${text}`);
  if (hidden) assert.ok(!text.includes(hidden), `Home no longer shows ${hidden}: ${text}`);
}

async function openClusterSettings(name) {
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${name}"]`)).click();
  return driver.wait(until.elementLocated(By.xpath('//label[.="Display name"]/following::input[1]')), 10_000);
}

// React only sees what the keyboard types, so the field is emptied with keys rather than WebDriver's clear().
async function retype(input, text) {
  const length = (await input.getAttribute("value")).length;
  await input.sendKeys(Key.END, ...Array(length).fill(Key.BACK_SPACE), text);
}

test("shows a renamed cluster on Home, after a restart too", async () => {
  driver = await startApp();
  await retype(await openClusterSettings(context), "e2e-lab");
  await driver.wait(until.elementLocated(By.xpath('//h2[.="e2e-lab"]')), 10_000);
  await driver.findElement(By.css(".settings-toggle")).click();
  await assertHome("e2e-lab");

  await stopApp(driver);
  driver = await startApp();
  await assertHome("e2e-lab");

  // An empty name goes back to the context, which leaves the saved settings as the other e2e files expect them.
  await retype(await openClusterSettings("e2e-lab"), "");
  await driver.findElement(By.css(".settings-toggle")).click();
  await assertHome(context, "e2e-lab");
});
