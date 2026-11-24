// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the deployment e2e/fixtures/logger.yaml describes: two pods that print numbered lines.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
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

test("follows the logs of a deployment's two pods, wraps, filters and searches them", async () => {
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
  const open = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Deployment e2e-logger"]//button[.="Logs l"]')), 30_000);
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
  // The header names the container and shows each pod by its suffix.
  assert.equal(await driver.findElement(By.css(`${LOG} .logv-faint`)).getText(), "2 pods, container logger");
  const pods = await driver.executeScript(`return [...document.querySelectorAll('${LOG} ul[aria-label="Pods"] .logv-pod')].map((pod) => pod.textContent)`);
  assert.equal(pods.filter((pod) => pod.startsWith("e2e-logger-")).length, 2, String(pods));
  assert.match(await driver.findElement(By.css(`${LOG} .capchip`)).getText(), /Following 2 of 2 pods/);

  // Following: lines printed after the view opened arrive.
  const last = async () => Math.max(...(await lines()).map(([, text]) => Number(text.split(" ").at(-1))));
  const before = await last();
  await driver.wait(async () => (await last()) > before + 2, 10_000, "new lines");

  // A line 300 characters wide scrolls sideways; wrapped, it does not.
  const log = await driver.findElement(By.css(`${LOG} [role="log"]`));
  const sideways = () => driver.executeScript("return arguments[0].scrollWidth - arguments[0].clientWidth", log);
  await driver.wait(async () => (await sideways()) > 100, 30_000, "a line wider than the pane");
  await log.sendKeys("w");
  await driver.wait(async () => (await sideways()) <= 0, 10_000, "no sideways scroll once wrapped");
  await log.sendKeys("w");

  // The Level filter keeps the error lines only.
  const levelOption = (name) => driver.findElement(By.xpath(`//section[@aria-label="Logs of deployment/e2e-logger"]//*[@aria-label="Level"]//label[normalize-space()="${name}"]`));
  await levelOption("Error").click();
  const levels = () => driver.executeScript(`return [...document.querySelectorAll('${LOG} .logv-line')].map((line) => line.classList.contains("error"))`);
  await driver.wait(async () => {
    const shown = await levels();
    return shown.length > 0 && shown.every(Boolean);
  }, 10_000, "only error lines");
  await levelOption("All").click();
  await driver.wait(async () => (await levels()).includes(false), 10_000, "every line again");

  // Searching marks the matches among the other lines and stops following at the last one; N moves to the one before.
  await driver.findElement(By.css(`${LOG} input[aria-label="Search the logs"]`)).sendKeys("needle");
  const count = () => driver.findElement(By.css(`${LOG} .logv-count`)).getText();
  await driver.wait(async () => /^\d+ of \d+$/.test(await count()), 10_000, "a match");
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Logs of deployment/e2e-logger"]//button[.="Follow"]')), 10_000, "following paused");
  // Read in one script: new lines re-render the list, so an element reference can go stale.
  const current = await driver.executeScript(`return [...document.querySelectorAll('${LOG} mark.cur')].map((mark) => mark.textContent)`);
  assert.deepEqual(current, ["needle"]);
  assert.ok((await lines()).some(([, text]) => !text.includes("needle")), "the lines without the search stay");
  assert.match(await driver.findElement(By.css(`${LOG} .logv-paused`)).getText(), /Paused while you search\. \d+ new lines? since/);
  const nth = Number((await count()).split(" ")[0]);
  assert.ok(nth > 1, await count());
  await log.sendKeys("N");
  await driver.wait(async () => (await count()).startsWith(`${nth - 1} of `), 10_000, "the match before");

  // Esc clears the search, and End follows again.
  await log.sendKeys(Key.ESCAPE);
  await driver.wait(async () => (await driver.findElements(By.css(`${LOG} .logv-count`))).length === 0, 10_000, "the search cleared");
  await log.sendKeys(Key.END);
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Logs of deployment/e2e-logger"]//button[.="Following"]')), 10_000, "following again");
  await resetLayout();
});

test("shows the log of the previous container with when and how it ended", async () => {
  // e2e/fixtures/crashloop-pod.yaml: a container that prints "starting" and exits 1, restarted with a back-off.
  const pods = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000);
  await pods.click();
  const cell = await driver.wait(until.elementLocated(By.xpath('//*[@role="grid" and @aria-label="Pods"]//td[.="e2e-crashloop"]')), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const tab = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Pod e2e-crashloop"]//*[@role="tab" and .="Logs"]')), 30_000);
  await tab.click();
  const previous = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Logs of pod/e2e-crashloop"]//button[.="Previous container"]')), 30_000);
  await previous.click();
  const ended = await driver.wait(
    until.elementLocated(By.xpath('//section[@aria-label="Logs of pod/e2e-crashloop"]//span[@class="logv-faint" and starts-with(., "Ended ")]')),
    30_000,
  );
  assert.match(await ended.getText(), /^Ended \d\d:\d\d:\d\d, exit 1$/);
  // The line is "starting", or the kubelet's note that the log is gone once it collected the container.
  await driver.wait(
    async () => (await driver.findElements(By.css('section[aria-label="Logs of pod/e2e-crashloop"] .logv-text'))).length > 0,
    30_000,
    "the log of the previous container",
  );
  await resetLayout();
});
