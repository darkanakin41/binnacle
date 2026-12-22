// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Actions whose effect only a real cluster proves. Each test creates its own object through the app and deletes it.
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
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** Runs a command of the app, as its webview does. */
async function invoke(command, args) {
  const { value, error } = await driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((value) => done({ value }), (error) => done({ error: String(error.message ?? error) }));`,
    command,
    { context, ...args },
  );
  if (error) throw new Error(`${command}: ${error}`);
  return value;
}

/** Opens the object `name` through the palette, and returns its detail. */
async function open(name, kind) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${name} :${kind.toLowerCase()}`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${name}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  return driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${kind} ${name}"]`)), 10_000);
}

/** WebDriver scrolls a control to the top, under the cluster tabs, which then take the click. */
async function click(xpath, timeout = 30_000) {
  const element = await driver.wait(until.elementLocated(By.xpath(xpath)), timeout);
  await driver.wait(until.elementIsEnabled(element), timeout);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

test("rolls a Deployment back to its first revision through the review", async () => {
  await resetLayout();
  const name = `e2e-rollback-${Date.now()}`;
  const target = { group: "apps", kind: "Deployment", namespace: "default", name };
  const labels = { app: name };
  // No replicas, so no image is pulled; the controller keeps the revisions all the same.
  const spec = { replicas: 0, selector: { matchLabels: labels }, template: { metadata: { labels }, spec: { containers: [{ name: "main", image: "e2e/web:1" }] } } };
  await invoke("create_resource", { group: "apps", kind: "Deployment", object: { apiVersion: "apps/v1", kind: "Deployment", metadata: { name, namespace: "default" }, spec }, dryRun: false });
  try {
    const live = async () => (await invoke("resource_detail", target)).object;
    const revision = (object) => object.metadata.annotations?.["deployment.kubernetes.io/revision"];
    await driver.wait(async () => revision(await live()) === "1", 30_000, "the first revision");
    // The controller writes the status meanwhile, which refuses an apply over an older version.
    await driver.wait(async () => {
      const object = await live();
      object.spec.template.spec.containers[0].image = "e2e/web:2";
      return invoke("apply_resource", { ...target, object, force: true, dryRun: false }).then(() => true, () => false);
    }, 30_000, "the second image applied");
    await driver.wait(async () => revision(await live()) === "2", 30_000, "the second revision");

    await open(name, "Deployment");
    const detail = `//section[@aria-label="Deployment ${name}"]`;
    await click(`${detail}//*[@role="tab" and .="Revisions"]`);
    await driver.wait(until.elementLocated(By.css(`[role="textbox"][aria-label="Pod template of ${name}, Revision 1"]`)), 30_000);
    await click(`${detail}//button[.="Roll back to revision 1"]`);
    await driver.wait(until.elementLocated(By.xpath('//*[@role="status" and .="Accepted by the API server"]')), 30_000);
    assert.equal((await live()).spec.template.spec.containers[0].image, "e2e/web:2", "the dry run stores nothing");
    await click(`${detail}//button[.="Apply"]`);
    await click('//dialog[@open]//button[.="Roll back deployment"]');
    await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="status" and starts-with(., "Rolled back to revision 1")]`)), 30_000);
    assert.equal((await live()).spec.template.spec.containers[0].image, "e2e/web:1");
    await driver.wait(async () => revision(await live()) === "3", 30_000, "Kubernetes numbers the first revision again");
    const revisions = await invoke("deployment_revisions", { namespace: "default", name });
    assert.deepEqual(revisions.map(({ revision, current, reused }) => [revision, current, reused]), [[3, true, true], [2, false, false]]);
  } finally {
    await invoke("delete_resource", target);
  }
});

test("runs a CronJob now, and opens the logs of its Job", async () => {
  await resetLayout();
  const name = `e2e-run-${Date.now()}`;
  const target = { group: "batch", kind: "CronJob", namespace: "default", name };
  const template = { spec: { restartPolicy: "Never", containers: [{ name: "main", image: "busybox:1.37", command: ["sh", "-c", "echo ran by hand"] }] } };
  const spec = { schedule: "0 0 1 1 *", jobTemplate: { spec: { template } } };
  await invoke("create_resource", { group: "batch", kind: "CronJob", object: { apiVersion: "batch/v1", kind: "CronJob", metadata: { name, namespace: "default" }, spec }, dryRun: false });
  try {
    await open(name, "CronJob");
    const detail = `//section[@aria-label="CronJob ${name}"]`;
    await click(`${detail}//button[.="Suspend"]`);
    await click('//dialog[@open]//button[.="Suspend cronjob"]');
    await driver.wait(until.elementLocated(By.xpath(`${detail}//button[.="Resume"]`)), 30_000);
    // A suspended CronJob runs by hand all the same.
    await click(`${detail}//button[.="Run now"]`);
    await click('//dialog[@open]//button[.="Run cronjob"]');
    await driver.wait(until.elementLocated(By.xpath(`//*[@role="log" and starts-with(@aria-label, "Lines of job/${name}-manual-")]//*[contains(., "ran by hand")]`)), 90_000);
    const { children } = await invoke("resource_detail", target);
    assert.equal(children.length, 1, "the CronJob owns the Job");
  } finally {
    await invoke("delete_resource", target);
  }
});
