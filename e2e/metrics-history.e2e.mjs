// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` runs the Prometheus of e2e/fixtures/promql.yaml in the namespace monitoring, which scrapes its own pod.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, goHome, startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(async () => {
  // Leaves the saved settings and the layout as the other e2e files expect them. A failed reset must still stop the app.
  try {
    await settings();
    await click(await driver.wait(until.elementLocated(By.xpath('//div[@aria-label="History source"]//label[normalize-space()="None"]')), 10_000));
    await closeSettings(driver);
    await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
    await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  } finally {
    await stopApp(driver);
  }
});

// WebDriver scrolls a button to the top of the page, under the cluster tabs, which then take the click.
async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

async function settings() {
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await click(await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${process.env.E2E_CONTEXT}"]`)));
  // Opened without a link, the page starts on the Cluster tab, even after a link opened the Metrics tab.
  await driver.wait(until.elementLocated(By.xpath('//div[contains(@class, "cpage")]//*[@role="tab" and @aria-selected="true" and .="Cluster"]')), 10_000);
  await click(await driver.wait(until.elementLocated(By.xpath('//div[contains(@class, "cpage")]//*[@role="tab" and .="Metrics"]')), 10_000));
}

/** Opens the Prometheus pod through the palette, then its Metrics tab, and returns its detail. */
async function openPrometheusMetrics() {
  await goHome(driver);
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("prometheus- :pod").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "prometheus-")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css('section.detail[aria-label^="Pod prometheus-"]')), 10_000);
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="Metrics"]')), 30_000));
  return detail;
}

test("without a PromQL source, the Metrics tab of a pod opens the metrics settings of its cluster", async () => {
  const context = process.env.E2E_CONTEXT;
  await openPrometheusMetrics();
  await click(await driver.wait(until.elementLocated(By.xpath(`//section[contains(@class, "detail")]//button[.="Set up metrics for ${context}"]`)), 30_000));
  await driver.wait(until.elementLocated(By.xpath(`//nav[@aria-label="Settings sections"]//button[@aria-current="page" and .="${context}"]`)), 10_000);
  await driver.wait(until.elementLocated(By.xpath('//div[contains(@class, "cpage")]//*[@role="tab" and @aria-selected="true" and .="Metrics"]')), 10_000);
  await driver.wait(until.elementLocated(By.xpath('//button[.="Detect sources"]')), 10_000);
  await closeSettings(driver);
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
});

test("the Metrics tab of a pod draws its history from the cluster's Prometheus, against its CPU limit", async () => {
  await settings();
  await click(await driver.wait(until.elementLocated(By.xpath('//button[.="Detect sources"]')), 10_000));
  await click(await driver.wait(until.elementLocated(By.css('button[aria-label="Use monitoring/prometheus:9090"]')), 30_000));
  await closeSettings(driver);
  const detail = await openPrometheusMetrics();

  // Read in one snapshot, as the panels re-render when their queries answer.
  const drawn = () =>
    driver.executeScript(
      `const panel = (name) => arguments[0].querySelector('section[aria-label="' + name + '"]');
       const chart = (name) => panel(name)?.querySelector('svg[role="img"]');
       return { memory: chart("Memory, per container")?.querySelectorAll("path.line").length ?? 0, cpu: chart("CPU, per container")?.textContent ?? "", text: arguments[0].textContent };`,
      detail,
    );
  let last;
  await driver.wait(
    async () => {
      last = await drawn();
      return last.memory > 0 && last.cpu.includes("limit 1");
    },
    60_000,
    "the memory and CPU charts",
  ).catch((error) => assert.fail(`${error.message}: ${last?.text}`));
  assert.match(last.text, /at monitoring\/prometheus/);
});
