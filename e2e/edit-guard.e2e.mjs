// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the Secret of e2e/fixtures/managed-secret.yaml, owned by the ExternalSecret of the same name.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const NAME = "e2e-eso-db";
const secret = { context, group: "", kind: "Secret", namespace: "default", name: NAME };

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The next e2e files expect the default layout. A failed reset must still stop the app.
after(async () => {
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

/** WebDriver scrolls a control to the top, under the cluster tabs, which then take the click. */
async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

/** The annotation the test edits, as the API server has it. */
const liveAnnotation = () =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((detail) => done(detail.object.metadata.annotations["binnacle.dev/e2e"]), (error) => done(error.message));`,
    secret,
  );

test("editing a Secret an ExternalSecret owns warns, asks before an apply and links to the ExternalSecret", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :secret`).perform();
  // ":secret" matches the ExternalSecret kind too, and both objects share the name.
  await click(await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and contains(., "${NAME}") and .//small[starts-with(., "Secret \u00b7")]]`)), 30_000));
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Secret ${NAME}"]`)), 10_000);
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="YAML"]')), 30_000));
  await click(await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//button[.="Edit"]')), 10_000));

  const guard = await driver.wait(until.elementLocated(By.css('section.detail [role="note"]')), 10_000);
  assert.match(await guard.getAttribute("textContent"), new RegExp(`This Secret is managed by ExternalSecret ${NAME}`));

  const line = await driver.wait(until.elementLocated(By.xpath('//*[contains(@class, "cm-line") and normalize-space()="binnacle.dev/e2e: before"]')), 10_000);
  await click(line);
  await driver.actions().sendKeys(Key.END, ...Array(6).fill(Key.BACK_SPACE), "after").perform();
  await click(await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Review changes")]')));
  // `make e2e` applies the Secret with kubectl, which owns the annotation.
  await click(await driver.wait(until.elementLocated(By.xpath('//*[@role="alert"]//button[.="Force apply"]')), 30_000));
  await driver.wait(until.elementLocated(By.xpath('//*[@role="status" and .="Accepted by the API server"]')), 30_000);

  await click(await detail.findElement(By.xpath('.//button[starts-with(normalize-space(), "Apply anyway")]')));
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), /Apply to a managed secret\?/);
  assert.match(await dialog.getText(), new RegExp(`ExternalSecret ${NAME} reconciles it`));
  await dialog.findElement(By.xpath('.//button[.="Cancel"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css("dialog[open]"))).length === 0, 10_000, "the dialog closed");
  assert.equal(await liveAnnotation(), "before", "a declined confirm applies nothing");

  await click(await detail.findElement(By.xpath('.//button[.="Edit the ExternalSecret instead"]')));
  await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="ExternalSecret ${NAME}"]`)), 30_000);
});
