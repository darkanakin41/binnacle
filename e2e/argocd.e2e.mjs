// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The Argo CD API: `make e2e` syncs the Application e2e/fixtures/argo-diff.yaml describes, changes the greeting of its
// ConfigMap on the cluster, and asks Argo CD for an admin token. The app reaches argocd-server through a port-forward,
// as a user without an Ingress would; the test sets its URL and token in Settings > Clusters.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const DETAIL = 'section.detail[aria-label="Application e2e-argo-diff"]';

/** Runs a command of the app's Rust side, as the webview does; resolves to its result, or `{ error }`. */
const invoke = (command, args) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(done, (e) => done({ error: String(e.message ?? e) }));`,
    command,
    args,
  );

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
});

// The saved URL and forward would carry over to the later e2e files.
after(async () => {
  try {
    await invoke("list_forwards").then((forwards) => Promise.all(forwards.map(({ id }) => invoke("stop_forward", { id }))));
    await invoke("save_argocd_token", { context, token: "" });
    const settings = await invoke("load_cluster_settings");
    if (settings?.[context]) {
      const { argocd, ...rest } = settings[context];
      await invoke("save_cluster_settings", { settings: { ...settings, [context]: rest } });
    }
    await resetLayout();
  } finally {
    await stopApp(driver);
  }
});

async function resetLayout() {
  await driver.wait(until.elementLocated(By.css('button[popovertarget="ws-layouts"]')), 30_000).then((button) => button.click());
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

async function click(element) {
  await driver.executeScript('arguments[0].scrollIntoView({ block: "center" })', element);
  await element.click();
}

test("the Diff tab shows the field changed on the cluster against Git", async () => {
  const forward = await invoke("start_forward", { context, forward: { namespace: "argocd", kind: "Service", name: "argocd-server", port: 80, localPort: 0 } });
  assert.ok(forward.localPort, JSON.stringify(forward));

  await click(await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000));
  await click(await driver.wait(until.elementLocated(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${context}"]`)), 10_000));
  const section = await driver.wait(until.elementLocated(By.xpath('//section[.//h3[.="Argo CD API"]]')), 10_000);
  const url = await section.findElement(By.xpath('.//label[.="API URL"]/following::input[1]'));
  await click(url);
  await url.sendKeys(`http://127.0.0.1:${forward.localPort}`);
  await section.findElement(By.css('input[aria-label="Argo CD token"]')).sendKeys(readFileSync(process.env.E2E_ARGOCD_TOKEN, "utf8").trim());
  await click(await section.findElement(By.xpath('.//button[.="Save"]')));
  await driver.wait(until.elementLocated(By.xpath('//section[.//h3[.="Argo CD API"]]//*[.="Saved in the OS keychain"]')), 10_000);
  await driver.wait(until.elementLocated(By.xpath('//section[h3[.="Integrations"]]//*[.="Token saved in the OS keychain"]')), 10_000);
  await closeSettings(driver);

  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-argo-diff :application").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "e2e-argo-diff")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  await click(await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Application e2e-argo-diff"]//*[@role="tab" and .="Diff"]`)), 30_000));

  // Argo CD compares again after the change on the cluster; each read of the tab asks it once, so the tab is reopened.
  const changed = () =>
    driver.executeScript(`
      const side = (name) => [...document.querySelectorAll('${DETAIL} [aria-label="ConfigMap e2e-argo-diff/e2e-config, ' + name + '"] .cm-changedLine')].map((line) => line.textContent);
      return { live: side("On the cluster"), git: side("In Git"), error: document.querySelector('${DETAIL} [role="alert"]')?.textContent };`);
  let shown;
  await driver.wait(
    async () => {
      shown = await changed();
      if (shown.live.length > 0) return true;
      await click(await driver.findElement(By.xpath(`//section[@aria-label="Application e2e-argo-diff"]//*[@role="tab" and .="History"]`)));
      await click(await driver.findElement(By.xpath(`//section[@aria-label="Application e2e-argo-diff"]//*[@role="tab" and .="Diff"]`)));
      await driver.sleep(2000);
      return false;
    },
    90_000,
    "the diff of the ConfigMap",
  ).catch((error) => assert.fail(`${error.message}: ${JSON.stringify(shown)}`));
  assert.ok(shown.live.some((line) => line.trim() === "greeting: drifted"), JSON.stringify(shown));
  assert.ok(shown.git.some((line) => line.trim() === "greeting: hello"), JSON.stringify(shown));
});
