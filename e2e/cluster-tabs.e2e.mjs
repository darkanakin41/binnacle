// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, goHome, startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

const context = process.env.E2E_CONTEXT;
const tab = () => driver.findElement(By.css('[role="tablist"][aria-label="Cluster tabs"] [role="tab"]:nth-child(2)'));

// The text content, as the tag and the name are separate flex items that getText may split.
const tabText = async () => (await tab()).getAttribute("textContent");

async function assertTab(text) {
  await driver.wait(async () => (await tabText()) === text, 10_000).catch(() => {});
  assert.equal(await tabText(), text);
}

async function openClusterSettings(name) {
  await driver.findElement(By.css(".settings-toggle")).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${name}"]`)).click();
  return driver.wait(until.elementLocated(By.xpath('//label[.="Display name"]/following::input[1]')), 10_000);
}

// React only sees what the keyboard types, so the field is emptied with keys rather than WebDriver's clear().
async function retype(input, text) {
  const length = (await input.getAttribute("value")).length;
  await input.sendKeys(Key.END, ...Array(length).fill(Key.BACK_SPACE), text);
}

test("opens a tab for the connected cluster", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('[role="tablist"][aria-label="Cluster tabs"] [role="tab"]:nth-child(2)')), 30_000);
  await assertTab(context);
  assert.equal(await (await tab()).getAttribute("aria-selected"), "true");
  // Without a saved layout the Overview opens.
  await driver.wait(until.elementLocated(By.xpath('//span[@class="ws-tab" and normalize-space()="Overview"]')), 10_000);
  await goHome(driver);
  await driver.wait(until.elementLocated(By.css("li.hcard")), 10_000);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("1").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 10_000);
});

test("a rename shows on the tab", async () => {
  await retype(await openClusterSettings(context), "e2e-tab");
  await assertTab("e2e-tab");
  // An empty name goes back to the context, which leaves the saved settings as the other e2e files expect them.
  await retype(await driver.findElement(By.xpath('//label[.="Display name"]/following::input[1]')), "");
  await assertTab(context);
});

test("marks a cluster set to production by hand", async () => {
  await driver.findElement(By.xpath('//*[@role="radiogroup"][@aria-label="Environment"]//*[.="Production"]')).click();
  await assertTab(`PROD${context}`);
  const frame = () => driver.executeScript('return getComputedStyle(document.querySelector(".app"), "::after").borderTopWidth');
  assert.equal(await frame(), "2px");

  await driver.findElement(By.xpath('//*[@role="radiogroup"][@aria-label="Environment"]//*[.="By context name"]')).click();
  await assertTab(context);
  assert.equal(await frame(), "0px");
  await closeSettings(driver);
});
