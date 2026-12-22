// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/crashloop-pod.yaml describes, whose container exits at once.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
});

after(async () => {
  // A failed test skips its own cleanup; the next files expect the default layout, and a failed reset must still stop the app.
  try {
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

const NAV = '//nav[@aria-label="Resources"]';
const ATTENTION = 'ul[aria-label="Needs attention"]';

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

test("a crash-looping pod appears in the attention list and its actions open its detail at their tab", async () => {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
  const head = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[@aria-expanded][span[@class="tl" and .="Cluster"]]`)), 30_000);
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  const item = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[.//span[@class="tl" and .="Overview"]]`)), 10_000);
  await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", item);
  await item.click();

  // The pod may be between two runs when the overview reads it; Refresh reads it again until it shows the back-off.
  const crashLooping = () =>
    driver.executeScript(`
      return [...document.querySelectorAll('${ATTENTION} > li')].some((row) =>
        row.textContent.includes('Pod CrashLoopBackOff') && row.textContent.includes('default / e2e-crashloop'))`);
  await driver.wait(until.elementLocated(By.css(ATTENTION)), 60_000);
  await driver.wait(
    async () => {
      if (await crashLooping()) return true;
      const refresh = await driver.findElements(By.xpath('//div[contains(@class, "overview")]//button[.="Refresh" and not(@disabled)]'));
      if (refresh.length > 0) await refresh[0].click();
      await driver.sleep(2_000);
      return false;
    },
    120_000,
    "the crash-looping pod is in the attention list",
  );

  // A concern's action opens the detail at the tab it names: Events, then Logs for a crash-looping pod.
  const DETAIL = '//section[contains(@class, "detail") and @aria-label="Pod e2e-crashloop"]';
  const concernAction = async (label) => {
    const button = await driver.findElement(By.css(`${ATTENTION} button[aria-label="${label}: Pod e2e-crashloop"]`));
    await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", button);
    await button.click();
  };
  // Read in the page, as the detail remounts at each action.
  const selected = (tab) =>
    driver.wait(
      () =>
        driver.executeScript(
          `return [...document.querySelectorAll('section.detail[aria-label="Pod e2e-crashloop"] [role="tab"]')].some((t) => t.textContent.startsWith(arguments[0]) && t.getAttribute("aria-selected") === "true")`,
          tab,
        ),
      30_000,
      `the ${tab} tab is selected`,
    );
  await concernAction("Events");
  await selected("Events");
  await concernAction("Logs");
  await selected("Logs");
  await driver.findElement(By.xpath(`${DETAIL}//*[@role="tab" and .="Overview"]`)).click();

  // The detail names why the container fails, and opens the logs of the run that crashed.
  const cause = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="Pod e2e-crashloop"] section[aria-label="Failure cause"]')), 30_000);
  assert.match(await cause.getText(), /Exited with code 1 \(Error\)/);

  // The Overview shows the newest events, and links to all of them.
  const all = await driver.wait(until.elementLocated(By.xpath(`${DETAIL}//section[@aria-label="Recent events"]//button[starts-with(@aria-label, "All ")]`)), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", all);
  await all.click();
  const events = await driver.findElement(By.xpath(`${DETAIL}//*[@role="tab" and starts-with(., "Events")]`));
  assert.equal(await events.getAttribute("aria-selected"), "true");
  await driver.findElement(By.xpath(`${DETAIL}//*[@role="tab" and .="Overview"]`)).click();

  const crashLogs = await driver.wait(until.elementLocated(By.xpath(`${DETAIL}//section[@aria-label="Failure cause"]//button[.="Logs before the crash"]`)), 10_000);
  await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", crashLogs);
  await crashLogs.click();
  await driver.wait(
    () => driver.executeScript(`return [...document.querySelectorAll('section.logv[aria-label="Logs of pod/e2e-crashloop"] .logv-text')].some((line) => line.textContent.includes("starting"))`),
    30_000,
    "the line the crashed run printed",
  );
});
