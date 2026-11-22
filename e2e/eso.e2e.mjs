// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// External Secrets Operator: `make e2e` installs ESO and creates the chains e2e/fixtures/external-secrets.yaml describes,
// served by ESO's fake provider.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The next e2e files expect the default layout.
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

async function open(query, name) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(query).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${name}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
}

/** The text of a section of the detail `label`, in one read, as the detail re-renders. */
const section = (label, title) =>
  driver.executeScript(`return document.querySelector(arguments[0])?.textContent ?? ""`, `section.detail[aria-label="${label}"] section[aria-label="${title}"]`);

async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

test("a failing sync shows the error of the ExternalSecret and of its store, which opens from the chain", async () => {
  await resetLayout();
  await open("e2e-broken-db :externalsecret", "e2e-broken-db");
  const label = "ExternalSecret e2e-broken-db";
  await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${label}"] section[aria-label="Sync"]`)), 30_000);
  // ESO keeps the provider's own message out of the API; its Ready condition and the store's say what failed.
  const sync = await section(label, "Sync");
  assert.match(sync, /ReadyFalse, SecretSyncedError/);
  assert.match(sync, /Last errorcould not get secret data from provider/);
  assert.match(sync, /StoreFalse InvalidProviderConfig: unable to validate store/);

  await click(await driver.findElement(By.xpath(`//section[@aria-label="${label}"]//section[@aria-label="Where it comes from"]//button[.="SecretStore e2e-broken-store"]`)));
  const store = "SecretStore e2e-broken-store";
  await driver.wait(async () => (await section(store, "Read by")).includes("ExternalSecret e2e-broken-db"), 30_000, "the store lists the ExternalSecret that reads from it");
  assert.match(await section(store, "Provider"), /Providerfake/);
});

test("a Secret opened from its ExternalSecret shows where it comes from and forces a sync", async () => {
  await resetLayout();
  // `:secret` names the ExternalSecret kinds too, so the Secret opens from the chain of its ExternalSecret.
  await open("e2e-db :externalsecret", "e2e-db");
  const chain = await driver.wait(
    until.elementLocated(By.xpath('//section[@aria-label="ExternalSecret e2e-db"]//section[@aria-label="Where it comes from"]//button[.="Secret e2e-db"]')),
    30_000,
  );
  await click(chain);
  const label = "Secret e2e-db";
  await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${label}"] section[aria-label="Where it comes from"]`)), 30_000);
  assert.match(await section(label, "Where it comes from"), /Secret e2e-db.*ExternalSecret e2e-db.*ClusterSecretStore e2e-fake.*Provider fake/);
  assert.match(await section(label, "Sync"), /ReadyTrue, SecretSynced/);

  const sync = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="${label}"]//button[.="Force sync"]`)), 30_000);
  await click(sync);
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Secret in default on ${context}`));
  await dialog.findElement(By.xpath('.//button[.="Force sync secret"]')).click();
  await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="${label}"]//*[@role="status" and .="Sync requested"]`)), 10_000);

  const annotations = await driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((d) => done(d.object.metadata.annotations ?? {}), (e) => done(String(e.message ?? e)));`,
    { context, group: "external-secrets.io", kind: "ExternalSecret", namespace: "default", name: "e2e-db" },
  );
  assert.match(annotations["force-sync"] ?? "", /^\d+$/, "the ExternalSecret carries the force-sync annotation");
});
