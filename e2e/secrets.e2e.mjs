// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Secret values: `make e2e` creates the Secret e2e/fixtures/secret.yaml describes. The test shortens the reveal and the
// clipboard timeouts through window.__BINNACLE_SECRET_TIMEOUTS__ rather than wait 24 and 30 real seconds.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const NAME = "e2e-secret";
const VALUE = "e2e-s3cret-value";
const REVEAL_MS = 2_000;
const CLIPBOARD_MS = 4_000;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The next e2e files expect the default layout.
after(async () => {
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** The text of the Data section, in one read, as the list of keys re-renders. */
const data = () => driver.executeScript('return document.querySelector(\'section.detail section[aria-label="Data"]\')?.textContent ?? ""');

/** What a paste puts in a scratch text area: the clipboard as the user would paste it. */
async function pasted() {
  await driver.executeScript(
    `const area = document.createElement("textarea");
     area.id = "e2e-paste";
     document.body.append(area);
     area.focus();`,
  );
  await driver.actions().keyDown(Key.CONTROL).sendKeys("v").keyUp(Key.CONTROL).perform();
  // The paste lands asynchronously; give it a moment before reading.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return driver.executeScript('const area = document.getElementById("e2e-paste"); const text = area.value; area.remove(); return text;');
}

test("revealing a Secret value hides it again, and copying it clears the clipboard after the timeout", async () => {
  await resetLayout();
  await driver.executeScript(`window.__BINNACLE_SECRET_TIMEOUTS__ = { revealMs: ${REVEAL_MS}, clipboardMs: ${CLIPBOARD_MS} }`);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :secret`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Secret ${NAME}"] section[aria-label="Data"]`)), 30_000);
  assert.match(await data(), /password\*{8}/);
  assert.doesNotMatch(await data(), new RegExp(VALUE));

  await driver.findElement(By.xpath('//section[contains(@class, "detail")]//button[@aria-label="Reveal password"]')).click();
  await driver.wait(async () => (await data()).includes(VALUE), 10_000, "the reveal shows the value");
  await driver.wait(async () => !(await data()).includes(VALUE), REVEAL_MS + 5_000, "the value hides after the reveal timeout");

  await driver.findElement(By.xpath('//section[contains(@class, "detail")]//button[@aria-label="Copy password"]')).click();
  await driver.wait(async () => (await data()).includes("The clipboard clears in"), 10_000, "the copy reports");
  assert.doesNotMatch(await data(), new RegExp(VALUE), "the copy does not show the value");
  assert.equal(await pasted(), VALUE);
  await driver.wait(async () => (await pasted()) === "", CLIPBOARD_MS + 5_000, "the clipboard clears after the timeout");
});
