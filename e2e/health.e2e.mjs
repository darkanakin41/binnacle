// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/unhealthy-pod.yaml describes, which never starts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { goHome, goToCluster, startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

const NAV = '//nav[@aria-label="Resources"]';
const PODS = By.xpath(`${NAV}//div[contains(@class, "rgroup")][.//span[@class="tl" and .="Pinned"]]//button[.//span[@class="tl" and .="Pods"]]`);

async function resetLayout() {
  await driver.wait(until.elementLocated(By.css('button[popovertarget="ws-layouts"]')), 30_000).then((button) => button.click());
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

test("the sidebar and the Home card count the same unhealthy objects", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await resetLayout();
  // The badge of the pinned Pods comes from the snapshot the connection saved.
  await driver.wait(until.elementLocated(PODS), 30_000);
  const badge = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[.//span[@class="tl" and .="Pods"]]//span[contains(@class, "bad")]`)), 30_000);
  const podProblems = Number(await badge.getText());
  assert.ok(podProblems >= 1, "the invalid image pod is counted");

  const homeTotal = async () => {
    await goHome(driver);
    const total = await driver.wait(until.elementLocated(By.xpath('//dt[.="Unhealthy"]/following-sibling::dd[1]')), 10_000).getText();
    await goToCluster(driver);
    // The sidebar is new after Home, and draws its badges once they are read.
    await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"] .rnav > .rgroup > .rhead .n.bad')), 10_000);
    return Number(total);
  };
  const sidebarTotal = () =>
    driver.executeScript(`
    return [...document.querySelectorAll('nav[aria-label="Resources"] .rnav > .rgroup > .rhead')]
      .map((head) => head.querySelector('.n.bad:not(.limit)'))
      .reduce((total, count) => total + (count ? Number(count.textContent) : 0), 0)`);
  // Both counts follow the live watches, so pods an earlier file scaled may still be arriving or leaving.
  let totals;
  await driver
    .wait(async () => (totals = [await homeTotal(), await sidebarTotal()])[0] === totals[1], 10_000)
    .catch(() => assert.fail(`Home counts ${totals?.[0]} unhealthy objects and the sidebar ${totals?.[1]}`));

  // The live list agrees: its Problems filter shows the pod the badge counts.
  await driver.findElement(PODS).click();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="grid" and @aria-label="Pods"]//td[contains(., "e2e-unhealthy")]')), 30_000);
  await driver.findElement(By.xpath('//*[@role="group" and @aria-label="Status"]/button[starts-with(normalize-space(), "Problems ")]')).click();
  await driver.wait(
    async () =>
      (await driver.executeScript(`return document.querySelectorAll('[role="grid"][aria-label="Pods"] tbody tr[aria-rowindex]').length`)) === podProblems,
    10_000,
    "the Problems filter shows as many pods as the badge counts",
  );
});

test("a status chip counts the pods of its health and filters the list to them", async () => {
  // The test before left the pod list open.
  await driver.findElement(By.css(".rlist-view")).click();
  const failing = await driver.wait(
    until.elementLocated(By.xpath('//*[@role="group" and @aria-label="Only the status"]/button[starts-with(normalize-space(), "Failing ")]')),
    30_000,
  );
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", failing);
  await failing.click();
  // The crash-looping pod comes and goes, so the count and the rows are read together until they agree.
  await driver.wait(
    async () => {
      const count = Number(await failing.findElement(By.css(".n")).getText());
      const rows = await driver.executeScript(`return document.querySelectorAll('[role="grid"][aria-label="Pods"] tbody tr[aria-rowindex]').length`);
      return (await failing.getAttribute("aria-pressed")) === "true" && count >= 1 && rows === count;
    },
    10_000,
    "the Failing chip shows as many pods as it counts",
  );
  await driver.findElement(By.xpath('//*[@role="grid" and @aria-label="Pods"]//td[contains(., "e2e-unhealthy")]'));
  await resetLayout();
});
