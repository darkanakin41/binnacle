// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` runs the Prometheus of e2e/fixtures/promql.yaml in the namespace monitoring.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

// WebDriver scrolls a button to the top of the page, under the cluster tabs, which then take the click.
async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

test("detection finds the k3d Prometheus, which answers a test query once confirmed", async () => {
  driver = await startApp();
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${process.env.E2E_CONTEXT}"]`)).click();
  await click(await driver.wait(until.elementLocated(By.xpath('//button[.="Detect sources"]')), 10_000));
  const use = await driver.wait(until.elementLocated(By.css('button[aria-label="Use monitoring/prometheus:9090"]')), 30_000);
  try {
    await click(use);
    assert.equal(await driver.findElement(By.css('input[placeholder="prometheus-operated"]')).getAttribute("value"), "prometheus");
    await click(await driver.findElement(By.xpath('//form[@aria-label="Test the source"]//button[.="Test"]')));
    const status = await driver.wait(until.elementLocated(By.css('.cpage [role="status"]')), 30_000);
    assert.match(await status.getText(), /^\d+ series, \d+ ms$/);
  } finally {
    // Leaves the saved settings as the other e2e files expect them.
    await click(await driver.findElement(By.xpath('//div[@aria-label="History source"]//label[normalize-space()="None"]')));
  }
});
