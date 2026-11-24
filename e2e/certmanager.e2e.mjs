// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// cert-manager: `make e2e` installs it and creates the self-signed chain e2e/fixtures/certificate.yaml describes.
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

after(async () => {
  // The default layout shows Home, which the next e2e files expect. A failed reset must still stop the app.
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

/** Opens the object `name` of the kind `kind` names through the palette, and returns its detail. */
async function open(name, kind, label) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${name} :${kind}`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${name}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  return section(label);
}

const section = (label) => driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${label}"]`)), 10_000);

async function click(element) {
  await driver.executeScript('arguments[0].scrollIntoView({ block: "center" })', element);
  await element.click();
}

/** The region `name` of a detail, once it loaded. */
const region = (detail, name) => driver.wait(async () => (await detail.findElements(By.css(`section[aria-label="${name}"]`)))[0], 30_000, `${name} shown`);

/** The names of the CertificateRequests of the Certificate, read as the webview reads its detail. */
const requests = () =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke("resource_detail", arguments[0]).then((d) => done(d.children.map((c) => c.name)), (e) => done(String(e.message ?? e)));`,
    { context, group: "cert-manager.io", kind: "Certificate", namespace: "default", name: "e2e-cert" },
  );

test("a TLS Secret shows its expiry from its Certificate and links along the chain to the issuer", async () => {
  await resetLayout();
  const secret = await open("e2e-cert-tls", "secret", "Secret e2e-cert-tls");
  assert.match(await (await region(secret, "Validity")).getAttribute("textContent"), /Expires\d+ days?/);
  await click(await secret.findElement(By.xpath('.//button[.="Certificate e2e-cert"]')));

  const certificate = await section("Certificate e2e-cert");
  assert.match(await (await region(certificate, "Validity")).getAttribute("textContent"), /Renewsin \d+ days?/);
  await click(await certificate.findElement(By.xpath('.//button[.="Issuer e2e-selfsigned"]')));

  const issuer = await section("Issuer e2e-selfsigned");
  const certificates = await region(issuer, "Certificates");
  await click(await certificates.findElement(By.xpath('.//button[.="Certificate e2e-cert"]')));
});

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

test("Copy certificate puts the PEM certificate of its Secret on the clipboard", async () => {
  await resetLayout();
  await open("e2e-cert", "certificate", "Certificate e2e-cert");
  await click(await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Certificate e2e-cert"]//button[.="Copy certificate"]')), 30_000));
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Certificate e2e-cert"]//*[@role="status" and .="Certificate copied"]')), 10_000);
  assert.match(await pasted(), /^-----BEGIN CERTIFICATE-----/);
});

test("Renew has cert-manager issue a new CertificateRequest", async () => {
  await resetLayout();
  const before = await requests();
  assert.ok(Array.isArray(before) && before.length > 0, `requests before: ${before}`);
  const detail = await open("e2e-cert", "certificate", "Certificate e2e-cert");
  const renew = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Certificate e2e-cert"]//button[.="Renew now"]')), 30_000);
  await click(renew);

  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Certificate in default on ${context}`));
  await click(await dialog.findElement(By.xpath('.//button[.="Renew certificate"]')));
  await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Certificate e2e-cert"]//*[@role="status" and .="Renewal requested"]')), 10_000);

  let after = before;
  await driver.wait(
    async () => {
      after = await requests();
      return Array.isArray(after) && after.some((name) => !before.includes(name));
    },
    60_000,
    "a new CertificateRequest",
  );
  assert.ok(await detail.isDisplayed(), `requests after: ${after}`);
});
