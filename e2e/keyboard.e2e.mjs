// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The browse flow with the keyboard only: each test goes on from where the one before left the focus.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  await driver.wait(until.elementLocated(By.css("li.hcard")), 10_000);
});

after(() => stopApp(driver));

const press = (...keys) => driver.actions().sendKeys(...keys).perform();
const pressShift = (key) => driver.actions().keyDown(Key.SHIFT).sendKeys(key).keyUp(Key.SHIFT).perform();
const focused = () => driver.switchTo().activeElement();
const panes = (count) => async () => (await driver.findElements(By.css(".dv-groupview"))).length === count;

/** The focus region of the focused element, from its closest `data-region`. */
const region = () => driver.executeScript('return document.activeElement.closest("[data-region]")?.dataset.region ?? null');

/** Presses `move` until the focused element matches `accessibleText`, a string or RegExp: its text or aria-label. */
async function pressUntil(move, accessibleText) {
  const seen = [];
  for (let i = 0; i < 20; i++) {
    const element = await focused();
    const text = ((await element.getAttribute("aria-label")) || (await element.getText())).trim();
    if (accessibleText instanceof RegExp ? accessibleText.test(text) : text === accessibleText) return element;
    seen.push(`${await element.getTagName()} "${text.slice(0, 30)}"`);
    await move();
  }
  assert.fail(`no focus on "${accessibleText}" after 20 key presses, focused: ${seen.join(", ")}`);
}

test("resets the layout and connects the cluster", async () => {
  await press(Key.F6);
  assert.equal(await region(), "list");
  // Start from one pane whatever an earlier run saved.
  await pressUntil(() => press(Key.TAB), "Layout Default");
  await press(Key.ENTER);
  await pressUntil(() => press(Key.TAB), "Reset to default");
  await press(Key.ENTER);
  await driver.wait(panes(1), 10_000, "one pane after the reset");

  await press(Key.F6);
  // The Home card offers Open once an earlier e2e file has connected the cluster.
  await pressUntil(() => press(Key.TAB), /^(Connect|Open)$/);
  await press(Key.ENTER);
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

test("moves to the sidebar with F6 and picks a kind", async () => {
  // From the list, F6 wraps to the first region: the cluster tabs.
  await press(Key.F6);
  assert.equal(await region(), "cluster-tabs");
  await press(Key.F6);
  assert.equal(await region(), "sidebar");
  await press(":");
  await driver.wait(async () => (await (await focused()).getAttribute("aria-label")) === "Go to kind", 10_000);
  await press("deployments", Key.ENTER);
  const current = await driver.wait(until.elementLocated(By.css('.ritem[aria-current="page"] .tl')), 10_000);
  assert.equal(await current.getAttribute("textContent"), "Deployments");
});

// #16 adds here: the list of the kind opens, and the arrow keys move through its rows.

test("returns to the list with Esc and splits the pane", async () => {
  await press(Key.ESCAPE);
  assert.equal(await region(), "list");
  await pressUntil(() => press(Key.TAB), "Split right");
  await press(Key.ENTER);
  await driver.wait(panes(2), 10_000, "two panes after the split");
  await pressShift(Key.F6);
  assert.equal(await region(), "sidebar");
});

test("shows and hides the keyboard map with ?", async () => {
  await press("?");
  const heading = await driver.wait(until.elementLocated(By.xpath('//h1[.="Keyboard map"]')), 10_000);
  assert.equal(await (await focused()).getId(), await heading.getId());
  await press("?");
  await driver.wait(until.stalenessOf(heading), 10_000);
});
