// The command palette finds a pod of the k3d cluster by part of its name and opens it. `make e2e` creates the pod
// e2e/fixtures/crashloop-pod.yaml describes, whose container exits at once.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(async () => {
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
}

async function click(element) {
  await driver.executeScript('arguments[0].scrollIntoView({ block: "center" })', element);
  await element.click();
}

const openPalette = () => driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();

test("Ctrl K, a pod name and Enter open the pod", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);

  await openPalette();
  const search = await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  assert.equal(await search.getId(), await driver.switchTo().activeElement().getId());
  // k3s runs CoreDNS in kube-system; :pod leaves out its Deployment, whose shorter name comes first.
  await driver.actions().sendKeys("coredns :pod").perform();
  const first = await driver
    .wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "Pod \u00b7 kube-system")]')), 30_000)
    .catch(async (error) => {
      const shown = await driver.executeScript('return document.querySelector("dialog[open]")?.textContent');
      throw new Error(`no coredns pod in the palette, it shows: ${shown}`, { cause: error });
    });
  const name = (await first.findElement(By.css(".pal-t")).getAttribute("textContent")).replace("Pod \u00b7 kube-system", "");
  assert.match(name, /^coredns-/);

  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[contains(@class, "dv-tab")][contains(., "Pod ${name}")]`)), 10_000);
  assert.equal((await driver.findElements(By.css("dialog[open]"))).length, 0);
});

test("Ctrl K lists the opened pod as recent and runs a command after >", async () => {
  await openPalette();
  const recent = await driver.wait(until.elementLocated(By.xpath('//*[@role="group"][.//*[.="Recent"]]//*[@role="option"]')), 10_000);
  assert.match(await recent.getAttribute("textContent"), /^coredns-/);

  await driver.actions().sendKeys("> show all keys", Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.xpath('//h1[.="Keyboard map"]')), 10_000);
});

test("Ctrl K shows the status of a crashing pod in its row", async () => {
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await openPalette();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-crashloop").perform();
  const status = await driver.wait(
    until.elementLocated(By.xpath('//*[@role="option"][contains(., "e2e-crashloop") and contains(., "Pod \u00b7 default")]//*[contains(@class, "pal-st")]')),
    30_000,
  );
  // Between two restarts the pod shows Error, then CrashLoopBackOff: both fail.
  assert.match(await status.getAttribute("textContent"), /^(CrashLoop|Error)$/);
});

test("Ctrl K on a pod detail lists its actions and Logs opens its Logs tab", async () => {
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = '//section[contains(@class, "detail") and @aria-label="Pod e2e-crashloop"]';
  const overview = await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="tab" and .="Overview"]`)), 30_000);
  await click(overview);

  await openPalette();
  const logs = await driver.wait(
    until.elementLocated(By.xpath('//*[@role="group"][.//*[.="Actions on the selected pod"]]//*[@role="option"][contains(., "Logs: pod/e2e-crashloop")]')),
    10_000,
  );
  assert.match(await logs.getAttribute("textContent"), /l$/);

  await driver.actions().sendKeys("logs:").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true"][contains(., "Logs: pod/e2e-crashloop")]')), 10_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="tab" and .="Logs" and @aria-selected="true"]`)), 10_000);
});
