// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/unhealthy-pod.yaml describes, which never starts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(() => stopApp(driver));

const NAV = '//nav[@aria-label="Resources"]';

test("the sidebar and the Home card count the same unhealthy objects", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  // The badge of the pinned Pods comes from the snapshot the connection saved.
  const pods = await driver.wait(until.elementLocated(By.xpath(`${NAV}//div[contains(@class, "rgroup")][.//span[@class="tl" and .="Pinned"]]//button[.//span[@class="tl" and .="Pods"]]`)), 30_000);
  const badge = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[.//span[@class="tl" and .="Pods"]]//span[contains(@class, "bad")]`)), 30_000);
  const podProblems = Number(await badge.getText());
  assert.ok(podProblems >= 1, "the invalid image pod is counted");

  const home = await driver.findElement(By.xpath('//dt[.="Unhealthy"]/following-sibling::dd[1]'));
  const sidebarTotal = await driver.executeScript(`
    return [...document.querySelectorAll('nav[aria-label="Resources"] .rnav > .rgroup > .rhead')]
      .filter((head) => head.querySelector('.tl').textContent !== 'Pinned')
      .map((head) => head.querySelector('.n.bad:not(.limit)'))
      .reduce((total, count) => total + (count ? Number(count.textContent) : 0), 0)`);
  assert.equal(Number(await home.getText()), sidebarTotal);

  // The live list agrees: its Problems filter shows the pod the badge counts.
  await pods.click();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="grid" and @aria-label="Pods"]//td[contains(., "e2e-unhealthy")]')), 30_000);
  await driver.findElement(By.xpath('//button[.="Problems"]')).click();
  await driver.wait(
    async () =>
      (await driver.executeScript(`return document.querySelectorAll('[role="grid"][aria-label="Pods"] tbody tr[aria-rowindex]').length`)) === podProblems,
    10_000,
    "the Problems filter shows as many pods as the badge counts",
  );
});
