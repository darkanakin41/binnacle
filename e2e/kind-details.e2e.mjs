// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the HPA, the CronJob and its Job that e2e/fixtures/kind-details.yaml describes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

after(async () => {
  // The default layout shows Home, which the next e2e files expect. A failed reset must still stop the app, or
  // tauri-driver keeps the test run alive.
  try {
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** Opens the object `name` of the kind `kind` names through the palette, and returns its loaded detail. */
async function open(name, kind, label) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${name} :${kind}`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${name}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  return section(label).catch(async (error) => {
    const shown = await driver.executeScript(
      `return { tabs: [...document.querySelectorAll(".dv-tab")].map((tab) => tab.textContent), dialog: document.querySelector("dialog[open]")?.textContent, details: [...document.querySelectorAll("section.detail")].map((d) => d.getAttribute("aria-label")) }`,
    );
    throw new Error(`no detail ${label}: ${JSON.stringify(shown)}`, { cause: error });
  });
}

const section = (label) => driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${label}"]`)), 10_000);
const region = (detail, name) => detail.findElement(By.css(`section[aria-label="${name}"]`));
const loaded = (detail, name) => driver.wait(async () => (await detail.findElements(By.css(`section[aria-label="${name}"]`))).length > 0, 30_000, `${name} shown`);

test("an HPA shows why it does not scale, its replica range and metric, and opens what it scales", async () => {
  await resetLayout();
  const detail = await open("e2e-scaler", "horizontalpodautoscaler", "HorizontalPodAutoscaler e2e-scaler");
  await loaded(detail, "Replicas");
  // Its Deployment has no replicas, so the HPA controller turns scaling off.
  await loaded(detail, "Scaling cause");
  assert.match(await region(detail, "Scaling cause").getAttribute("textContent"), /Scaling is off.*replica count of the target is zero/);
  assert.ok(await detail.findElement(By.xpath('.//button[.="Change replica range"]')).isDisplayed());
  const replicas = await region(detail, "Replicas").getAttribute("textContent");
  assert.match(replicas, /Minimum1/);
  assert.match(replicas, /Maximum3/);
  assert.match(await region(detail, "Metrics").getAttribute("textContent"), /cpu Resource.*\/ 50% target/);

  const target = await detail.findElement(By.xpath('.//button[.="Scale target"]'));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", target);
  await target.click();
  await section("Deployment e2e-web");
});

test("a CronJob shows its schedule, its next run and its jobs, which open", async () => {
  await resetLayout();
  const detail = await open("e2e-cron", "cronjob", "CronJob e2e-cron");
  await loaded(detail, "Schedule");
  const schedule = await region(detail, "Schedule").getAttribute("textContent");
  assert.match(schedule, /Schedule0 0 1 1 \*/);
  // The schedule runs on January 1st, at most a year away.
  assert.match(schedule, /Next runin \d+(d|h|m)/);

  const job = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Jobs"]//button[.="Job e2e-cron-manual"]')), 10_000);
  await job.click();
  const jobDetail = await section("Job e2e-cron-manual");
  await loaded(jobDetail, "Completions");
  assert.match(await region(jobDetail, "Completions").getAttribute("textContent"), /SuspendedYes/);
});

// `make e2e` creates the deployment e2e/fixtures/logger.yaml describes: two pods that print numbered lines.
test("a Deployment shows its replicas and pods, and its Logs tab follows them", async () => {
  await resetLayout();
  const detail = await open("e2e-logger", "deployment", "Deployment e2e-logger");
  await loaded(detail, "Replicas");
  assert.match(await region(detail, "Replicas").getAttribute("textContent"), /Desired2Ready2Updated2Available2/);
  assert.equal((await region(detail, "Pods").getAttribute("textContent")).match(/Pod e2e-logger-/g)?.length, 2);

  const tab = await detail.findElement(By.xpath('.//*[@role="tab" and .="Logs"]'));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", tab);
  await tab.click();
  await driver.wait(
    () =>
      driver.executeScript(`
        const tags = [...document.querySelectorAll('section.detail[aria-label="Deployment e2e-logger"] section.logv .logv-tag')].map((tag) => tag.textContent);
        return tags.includes("A") && tags.includes("B");`),
    60_000,
    "lines of both pods",
  );

  // The tab's log view wraps, filters by level and searches like the Logs view.
  const LOG = 'section.detail[aria-label="Deployment e2e-logger"] section.logv';
  const log = await driver.findElement(By.css(`${LOG} [role="log"]`));
  await log.sendKeys("w");
  await driver.wait(async () => (await log.getAttribute("class")).includes("wrap"), 10_000, "wrapped");
  await driver.findElement(By.xpath(`//section[@aria-label="Deployment e2e-logger"]//*[@aria-label="Level"]//label[normalize-space()="Error"]`)).click();
  await driver.wait(
    () =>
      driver.executeScript(`const lines = [...document.querySelectorAll('${LOG} .logv-line')];
        return lines.length > 0 && lines.every((line) => line.classList.contains("error"));`),
    30_000,
    "only error lines",
  );
  await driver.findElement(By.css(`${LOG} input[aria-label="Search the logs"]`)).sendKeys("error");
  await driver.wait(async () => /^\d+ of \d+$/.test(await driver.findElement(By.css(`${LOG} .logv-count`)).getText()), 10_000, "the match counter");
});
