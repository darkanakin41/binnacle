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

test("connects the cluster and resets the layout", async () => {
  // Home is the list region until a cluster opens.
  for (let i = 0; i < 3 && (await region()) !== "list"; i++) await press(Key.F6);
  assert.equal(await region(), "list");
  // The Home card offers Open once an earlier e2e file has connected the cluster.
  await pressUntil(() => press(Key.TAB), /^(Connect|Open)$/);
  await press(Key.ENTER);
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);

  // Start from one pane whatever an earlier run saved.
  for (let i = 0; i < 6 && (await region()) !== "context"; i++) await press(Key.F6);
  // The bar was entered on Home, where it holds the settings alone, and F6 goes back to where a region was left.
  await pressUntil(() => pressShift(Key.TAB), /^Layout Default/);
  await press(Key.ENTER);
  await pressUntil(() => press(Key.TAB), "Reset to default");
  await press(Key.ENTER);
  await driver.wait(panes(1), 10_000, "one pane after the reset");
});

test("moves to the sidebar with F6 and picks a kind", async () => {
  assert.equal(await region(), "context", "the layout menu gives the focus back to its chip");
  await pressShift(Key.F6);
  assert.equal(await region(), "cluster-tabs");
  await press(Key.F6);
  assert.equal(await region(), "context");
  await press(Key.F6);
  assert.equal(await region(), "sidebar");
  await press(":");
  await driver.wait(async () => (await (await focused()).getAttribute("aria-label")) === "Go to kind", 10_000);
  await press("deployments", Key.ENTER);
  const current = await driver.wait(until.elementLocated(By.css('.ritem[aria-current="page"] .tl')), 10_000);
  assert.equal(await current.getAttribute("textContent"), "Deployments");
});

const rowIndex = async () => (await focused()).getAttribute("aria-rowindex");

test("opens the list of the kind and moves through its rows", async () => {
  await driver.wait(until.elementLocated(By.css('[role="grid"][aria-label="Deployments"] tr[aria-rowindex="3"]')), 30_000);
  for (let i = 0; i < 8 && (await region()) !== "list"; i++) await press(Key.F6);
  assert.equal(await region(), "list");
  assert.equal(await rowIndex(), "2", "the first row has the focus");

  await press(Key.ARROW_DOWN);
  assert.equal(await rowIndex(), "3");
  await press(Key.ARROW_UP);
  assert.equal(await rowIndex(), "2");
});

test("opens the detail of the row beside the list with Enter and reaches it with F6", async () => {
  await press(Key.ENTER);
  assert.equal(await (await focused()).getAttribute("aria-selected"), "true", "the list keeps the focus and the selection");
  await driver.wait(panes(2), 10_000, "the detail opens in a pane beside the list");
  await driver.wait(until.elementLocated(By.css('[data-region="detail"] .dbody')), 30_000, "the detail loaded");
  await press(Key.F6);
  assert.equal(await region(), "detail");
});

test("returns to the list with Esc and splits the pane", async () => {
  await press(Key.ESCAPE);
  assert.equal(await region(), "list");
  // The pane's actions come before its toolbar and rows.
  await pressUntil(() => pressShift(Key.TAB), "Split right");
  await press(Key.ENTER);
  await driver.wait(panes(3), 10_000, "three panes after the split");
  await press(Key.ESCAPE);
  assert.equal(await region(), "list");
  await pressShift(Key.F6);
  assert.equal(await region(), "list-toolbar");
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
