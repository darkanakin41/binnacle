// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/unhealthy-pod.yaml describes, whose kubelet reports Warning events.
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(async () => {
  // A failed test skips its own cleanup; the next files expect Home, and a failed reset must still stop the app.
  try {
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

const GRID = '[role="grid"][aria-label="Events"]';

// The default layout shows Home, which the next e2e files expect; this test leaves its tabs open otherwise.
async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

test("a failing pod's warning event opens the pod", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  // Start from one pane whatever an earlier run saved, so no earlier tab covers the list.
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
  const head = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="Cluster"]]')),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  await driver.findElement(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Events"]]')).click();

  const warnings = await driver.wait(until.elementLocated(By.xpath('//*[@role="group" and @aria-label="Type"]/button[normalize-space()="Warnings"]')), 30_000);
  await warnings.click();
  // The Type of each shown row; the column is found on each call, as the grid may not have its head yet.
  const shown = () =>
    driver.executeScript(`
      const type = [...document.querySelectorAll('${GRID} thead th')].findIndex((th) => th.textContent === "Type") + 1;
      return type ? [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex] td:nth-child(' + type + ')')].map((td) => td.textContent) : [];`);
  // The list applies the filter after the chip shows pressed; wait for it before reading or clicking a row.
  await driver.wait(
    async () => {
      const types = await shown();
      return (await warnings.getAttribute("aria-pressed")) === "true" && types.length > 0 && types.every((type) => type === "Warning");
    },
    10_000,
    "only warnings",
  );
  const cell = await driver.wait(until.elementLocated(By.xpath(`//*[@role="grid" and @aria-label="Events"]//td[.="pod/e2e-unhealthy"]`)), 60_000);

  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const detail = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Pod e2e-unhealthy"]')), 10_000);
  await driver.wait(async () => /default/.test(await detail.getText()), 30_000, "the pod detail loaded");
  await resetLayout();
});
