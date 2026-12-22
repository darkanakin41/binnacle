// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;

after(() => stopApp(driver));

const context = process.env.E2E_CONTEXT;
// The names come from two loads at start-up, so Home is read until it shows the expected one.
async function assertHome(shown, hidden) {
  let text = "";
  await driver
    .wait(async () => {
      const [home] = await driver.findElements(By.css(".home"));
      text = home ? await home.getText() : "";
      return text.includes(shown) && !(hidden && text.includes(hidden));
    }, 10_000)
    .catch(() => {});
  assert.ok(text.includes(shown), `Home shows ${shown}: ${text}`);
  if (hidden) assert.ok(!text.includes(hidden), `Home no longer shows ${hidden}: ${text}`);
}

async function openClusterSettings(name) {
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${name}"]`)).click();
  return driver.wait(until.elementLocated(By.xpath('//label[.="Display name"]/following::input[1]')), 10_000);
}

// React only sees what the keyboard types, so the field is emptied with keys rather than WebDriver's clear().
async function retype(input, text) {
  const length = (await input.getAttribute("value")).length;
  await input.sendKeys(Key.END, ...Array(length).fill(Key.BACK_SPACE), text);
}

test("shows a renamed cluster on Home, after a restart too", async () => {
  driver = await startApp();
  await retype(await openClusterSettings(context), "e2e-lab");
  await driver.wait(until.elementLocated(By.xpath('//h2[.="e2e-lab"]')), 10_000);
  await closeSettings(driver);
  await assertHome("e2e-lab");

  await stopApp(driver);
  driver = await startApp();
  await assertHome("e2e-lab");

  // An empty name goes back to the context, which leaves the saved settings as the other e2e files expect them.
  await retype(await openClusterSettings("e2e-lab"), "");
  await closeSettings(driver);
  await assertHome(context, "e2e-lab");
});

test("keeps the scrolled settings below the cluster tabs", async () => {
  // The layout of the cluster takes the place of a Settings tab opened before it connects.
  await (await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000)).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await openClusterSettings(context);
  try {
    // The last control of the page, so WebDriver scrolls the page down to click it.
    await driver.findElement(By.xpath('//summary[.="Advanced"]')).click();
    const layout = await driver.executeScript(`
      const page = document.scrollingElement;
      return {
        pageScrolls: page.scrollHeight > page.clientHeight,
        paneScrolls: [...document.querySelectorAll(".dv-view")].some((view) => view.scrollHeight > view.clientHeight),
        tabsTop: document.querySelector(".ctabs").getBoundingClientRect().top,
        open: document.querySelector("details.csec").open,
      };`);
    assert.deepEqual(layout, { pageScrolls: false, paneScrolls: false, tabsTop: 0, open: true });
  } finally {
    await closeSettings(driver);
  }
});

test("switches to the Metrics tab and back, then jumps to a section of the Cluster tab", async () => {
  const tab = (name) => By.xpath(`//div[contains(@class, "cpage")]//*[@role="tab" and .="${name}"]`);
  await openClusterSettings(context);
  try {
    await driver.findElement(tab("Metrics")).click();
    await driver.wait(until.elementLocated(By.xpath('//button[.="Detect sources"]')), 10_000);
    assert.equal((await driver.findElements(By.css('nav[aria-label="Sections"]'))).length, 0);

    await driver.findElement(tab("Cluster")).click();
    const safety = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Sections"]//button[.="Safety"]')), 10_000);
    await safety.click();
    await driver.wait(async () => (await safety.getAttribute("aria-current")) === "location", 10_000, "Safety is marked");
    // The pane scrolls the section to its top.
    const offset = await driver.executeScript(`
      const section = document.querySelector('.cpage section[aria-labelledby$="-safety"]');
      return section.getBoundingClientRect().top - section.closest(".ws-view").getBoundingClientRect().top;`);
    assert.ok(Math.abs(offset) < 2, `Safety at the top of the pane: ${offset}`);
  } finally {
    await closeSettings(driver);
  }
});
