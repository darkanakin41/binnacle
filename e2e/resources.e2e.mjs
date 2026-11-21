// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The resource list of pods on the k3d cluster: kube-system runs coredns, traefik and the k3s helper pods.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
});

after(() => stopApp(driver));

const GRID = '[role="grid"][aria-label="Pods"]';
const names = () =>
  driver.executeScript(
    `return [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex] td.name')].map((cell) => cell.textContent)`,
  );

test("opens the pods of the cluster from the sidebar", async () => {
  const pods = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000);
  await pods.click();
  await driver.wait(async () => (await names()).length > 2, 30_000, "pods listed");
  assert.ok((await names()).some((name) => name.startsWith("coredns-")));
});

test("filters the pods by text", async () => {
  const filter = await driver.findElement(By.css('input[aria-label="Filter Pods"]'));
  await filter.sendKeys("coredns");
  await driver.wait(async () => {
    const shown = await names();
    return shown.length === 1 && shown[0].startsWith("coredns-");
  }, 10_000, "only coredns left");
  await filter.sendKeys(Key.chord(Key.CONTROL, "a"), Key.BACK_SPACE);
  await driver.wait(async () => (await names()).length > 2, 10_000, "every pod back");
});

test("sorts the pods by name both ways", async () => {
  const header = await driver.findElement(By.css(`${GRID} th button.sort`));
  assert.equal(await header.getText(), "Name");
  const sortedBy = async (descending) => {
    const shown = await names();
    const expected = [...shown].sort();
    if (descending) expected.reverse();
    return JSON.stringify(shown) === JSON.stringify(expected);
  };
  await header.click();
  await driver.wait(() => sortedBy(false), 10_000, "names ascending");
  await driver.findElement(By.css(`${GRID} th button.sort`)).click();
  await driver.wait(() => sortedBy(true), 10_000, "names descending");
  const th = await driver.findElement(By.css(`${GRID} th[aria-sort]`));
  assert.equal(await th.getAttribute("aria-sort"), "descending");
});

test("opens a pod", async () => {
  // Sorted descending, coredns may sit below the fold of the pane. WebKitWebDriver clicks cells, not table rows.
  const cell = await driver.findElement(By.xpath(`//*[@role="grid" and @aria-label="Pods"]//td[contains(., "coredns-")]`));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const row = await cell.findElement(By.xpath("./.."));
  assert.equal(await row.getAttribute("aria-selected"), "true");
});
