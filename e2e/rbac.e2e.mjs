// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The RBAC-aware UI: the app runs as the read-only user of e2e/fixtures/readonly-user.yaml, whose kubeconfig `make e2e`
// writes with its context named after the e2e one, plus -readonly. It may read pods but not Secrets, and write nothing.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const context = `${process.env.E2E_CONTEXT}-readonly`;
const POD = "e2e-unhealthy";

before(async () => {
  // The app reads only this kubeconfig, so Home lists the read-only context alone.
  process.env.KUBECONFIG = process.env.E2E_READONLY_KUBECONFIG;
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

after(async () => {
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** The text of what describes `element` for assistive tech. */
async function description(element) {
  const id = await element.getAttribute("aria-describedby");
  assert.ok(id, "the disabled action names its reason");
  // The reason is in the closed details, which getText leaves out.
  return driver.findElement(By.id(id)).getAttribute("textContent");
}

test("a kind the user may not list opens on why, with the kubectl check", async () => {
  await resetLayout();
  const head = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="Config"]]')),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  const secrets = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[contains(@class, "locked")][span[.="Secrets"]]')), 30_000);
  await secrets.click();

  const denied = await driver.wait(until.elementLocated(By.xpath('//*[contains(@class, "denied")][h3[.="You cannot list Secrets in default"]]')), 10_000);
  const text = await denied.getText();
  assert.match(text, new RegExp(`may not list secrets in default`));
  assert.match(text, new RegExp(`kubectl auth can-i list secrets -n default --context ${context}`));
  assert.ok(await denied.findElement(By.xpath('.//button[.="Copy access request"]')).isEnabled());

  // Beside it, what the user can do in the namespace, from the rules review, and a way to another namespace.
  const summary = await driver.wait(until.elementLocated(By.css('section[aria-label="What you can do in default"]')), 10_000);
  const row = (what) => summary.findElement(By.xpath(`.//tr[th[.="${what}"]]`)).getText();
  assert.match(await row("Pods"), /get, list, watch\s+Allowed/);
  assert.match(await row("Shell (pods/exec)"), /Not allowed/);
  assert.match(await row("Secrets"), /Not allowed/);
  const switchNamespace = await summary.findElement(By.xpath('.//button[.="Switch namespace"]'));
  await driver.executeScript("arguments[0].scrollIntoView({block: 'center'})", switchNamespace);
  await switchNamespace.click();
  await driver.wait(() => driver.executeScript('return document.getElementById("ctx-namespaces").matches(":popover-open")'), 10_000, "the namespace picker opens");
  await driver.actions().sendKeys(Key.ESCAPE).perform();
});

test("Delete, Shell and Edit YAML of a pod are disabled with the reason RBAC gives", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${POD} :pod`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${POD}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Pod ${POD}"]`)), 10_000);

  const remove = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Pod ${POD}"]//button[.="Delete"]`)), 30_000);
  assert.equal(await remove.isEnabled(), false);
  assert.match(await description(remove), new RegExp(`may not delete pods/${POD} in default`));
  const shell = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Pod ${POD}"]//button[.="Shell"]`)), 30_000);
  assert.equal(await shell.isEnabled(), false);
  assert.match(await description(shell), new RegExp(`may not create pods/${POD}/exec in default`));

  await (await detail.findElement(By.xpath('.//*[@role="tab" and .="YAML"]'))).click();
  const edit = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Pod ${POD}"]//button[.="Edit"]`)), 10_000);
  await driver.wait(async () => !(await edit.isEnabled()), 10_000, "Edit is disabled once the access review answers");
  assert.match(await description(edit), new RegExp(`may not update pods/${POD} in default`));
});
