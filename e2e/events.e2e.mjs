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

  // The Type and Object of each shown row; the columns are found on each call, as the grid may not have its head yet.
  const shown = () =>
    driver.executeScript(`
      const at = (name) => [...document.querySelectorAll('${GRID} thead th')].findIndex((th) => th.textContent === name) + 1;
      const [type, object] = [at("Type"), at("Object")];
      return type && object
        ? [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex]')].map((tr) => tr.children[type - 1].textContent + " " + tr.children[object - 1].textContent)
        : [];`);
  // The toolbar gains its other controls with the first rows, which moves the chips under a click sent before.
  await driver.wait(async () => (await shown()).length > 0, 30_000, "events listed");
  const warnings = await driver.findElement(By.xpath('//*[@role="group" and @aria-label="Type"]/button[starts-with(normalize-space(), "Warning ")]'));
  await warnings.click();
  // Newer events of other objects move the rows under a click; with only the pod's events left, any row opens it.
  await driver.findElement(By.css('input[aria-label="Filter Events"]')).sendKeys("e2e-unhealthy");
  await driver.wait(
    async () => {
      const rows = await shown();
      return (await warnings.getAttribute("aria-pressed")) === "true" && rows.length > 0 && rows.every((row) => row === "Warning pod/e2e-unhealthy");
    },
    60_000,
    "only the warnings of the pod",
  );
  const cell = await driver.findElement(By.xpath(`//*[@role="grid" and @aria-label="Events"]//td[.="pod/e2e-unhealthy"]`));

  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const detail = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Pod e2e-unhealthy"]')), 10_000);
  await driver.wait(async () => /default/.test(await detail.getText()), 30_000, "the pod detail loaded");
  await resetLayout();
});
