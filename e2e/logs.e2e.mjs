// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the deployment e2e/fixtures/logger.yaml describes: two pods that print numbered lines.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

const LOG = 'section.logv[aria-label="Logs of deployment/e2e-logger"]';
// Each line as its pod tag and text.
const lines = () =>
  driver.executeScript(
    `return [...document.querySelectorAll('${LOG} .logv-line')].map((line) => [line.querySelector(".logv-tag")?.textContent, line.querySelector(".logv-text").textContent])`,
  );

test("follows the logs of a deployment's two pods, and searches them", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
  const deployments = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Deployments"]]')),
    30_000,
  );
  await deployments.click();
  const cell = await driver.wait(until.elementLocated(By.xpath('//*[@role="grid" and @aria-label="Deployments"]//td[.="e2e-logger"]')), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const open = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Deployment e2e-logger"]//button[.="Logs"]')), 30_000);
  await open.click();

  await driver.wait(until.elementLocated(By.css(LOG)), 10_000);
  await driver.wait(
    async () => {
      const tags = new Set((await lines()).map(([tag]) => tag));
      return tags.has("A") && tags.has("B");
    },
    60_000,
    "lines of both pods",
  );
  const pods = await driver.findElement(By.css(`${LOG} ul[aria-label="Pods"]`)).getText();
  assert.equal(pods.match(/e2e-logger-/g)?.length, 2, pods);
  assert.match(await driver.findElement(By.css(`${LOG} .capchip`)).getText(), /Following 2 of 2 pods/);

  // Following: lines printed after the view opened arrive.
  const last = async () => Math.max(...(await lines()).map(([, text]) => Number(text.split(" ").at(-1))));
  const before = await last();
  await driver.wait(async () => (await last()) > before + 2, 10_000, "new lines");

  await driver.findElement(By.css(`${LOG} input[aria-label="Search the logs"]`)).sendKeys("needle");
  await driver.wait(
    async () => {
      const shown = await lines();
      return shown.length > 0 && shown.every(([, text]) => text.includes(" needle "));
    },
    10_000,
    "only the lines with needle",
  );
  // Read in one script: new lines re-render the list, so an element reference can go stale.
  const marks = await driver.executeScript(`return [...document.querySelectorAll('${LOG} .logv-text mark')].map((mark) => mark.textContent)`);
  assert.ok(marks.length > 0 && marks[0] === "needle", String(marks));
  assert.match(await driver.findElement(By.css(`${LOG} .logv-count`)).getText(), /^\d+ lines?$/);
  await resetLayout();
});
