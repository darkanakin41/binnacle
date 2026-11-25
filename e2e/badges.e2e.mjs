// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/badge-pod.yaml describes, which never starts, and the test deletes it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const NAV = '//nav[@aria-label="Resources"]';
const PODS_BADGE = `${NAV}//div[contains(@class, "rgroup")][.//span[@class="tl" and .="Pinned"]]//button[.//span[@class="tl" and .="Pods"]]//span[contains(@class, "bad")]`;

before(async () => {
  driver = await startApp();
});

after(async () => {
  // The next files expect the default layout, and a failed reset must still stop the app.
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

const invoke = (command, args) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(() => done("ok"), (error) => done(error.message ?? String(error)));`,
    command,
    args,
  );

/** The count of the pinned Pods badge, 0 without one. */
const podProblems = async () => {
  const badges = await driver.findElements(By.xpath(PODS_BADGE));
  return badges.length ? Number(await badges[0].getText()) : 0;
};

test("a deleted unhealthy pod leaves the sidebar badge on the Overview Refresh", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();

  const badge = await driver.wait(until.elementLocated(By.xpath(PODS_BADGE)), 30_000);
  const before = Number(await badge.getText());
  assert.ok(before >= 1, "the pod to delete is counted");
  assert.match(await badge.getAttribute("title"), /^Pods: \d+ with problems in all namespaces, as of \d\d:\d\d/);

  const head = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[@aria-expanded][span[@class="tl" and .="Cluster"]]`)), 10_000);
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  const overview = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[.//span[@class="tl" and .="Overview"]]`)), 10_000);
  await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", overview);
  await overview.click();

  const pod = { context: process.env.E2E_CONTEXT, group: "", kind: "Pod", namespace: "default", name: "e2e-badge-gone" };
  assert.equal(await invoke("delete_resource", pod), "ok");
  // The crash-looping pod may start between two counts, so Refresh counts again until the deleted pod is gone.
  await driver.wait(
    async () => {
      const refresh = await driver.findElements(By.xpath('//div[contains(@class, "overview")]//button[.="Refresh" and not(@disabled)]'));
      if (refresh.length > 0) await refresh[0].click();
      await driver.sleep(2_000);
      return (await podProblems()) < before;
    },
    60_000,
    "the badge leaves the deleted pod",
  );
});
