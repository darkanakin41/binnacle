// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// Helm: the app runs the helm binary of the dev image. The test installs e2e/fixtures/chart as a release with two
// revisions, rolls it back to the first from the History tab and uninstalls it after.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
/** The Helm group header, when this file expanded it: the sidebar remembers it per cluster. */
let expanded;

const RELEASE = "e2e-helm";
const helm = (...args) => execFileSync("helm", [...args, `--kube-context=${process.env.E2E_CONTEXT}`, "--namespace=default"], { stdio: "inherit" });

before(async () => {
  helm("uninstall", RELEASE, "--ignore-not-found", "--wait");
  helm("install", RELEASE, "e2e/fixtures/chart", "--set", "message=one");
  helm("upgrade", RELEASE, "e2e/fixtures/chart", "--set", "message=two");
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await resetLayout();
});

after(async () => {
  // The next e2e files expect the default layout. A failed reset must still stop the app.
  try {
    if (expanded) await click(expanded);
    await resetLayout();
  } finally {
    await stopApp(driver);
    helm("uninstall", RELEASE, "--ignore-not-found");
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

/** Waits for an enabled button the view renders once helm or the access review answers, then clicks it. */
async function clickWhenReady(xpath, what) {
  let found;
  await driver.wait(
    async () => {
      [found] = await driver.findElements(By.xpath(xpath));
      return found && (await found.isEnabled());
    },
    30_000,
    what,
  );
  await click(found);
}

test("rolls a Helm release back to its first revision", async () => {
  const head = await driver.wait(
    until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[@aria-expanded][span[@class="tl" and .="Helm"]]')),
    30_000,
  );
  if ((await head.getAttribute("aria-expanded")) === "false") {
    await click(head);
    expanded = head;
  }
  const group = await driver.findElement(By.id(await head.getAttribute("aria-controls")));
  await driver.wait(until.elementIsVisible(group), 10_000);
  await click(await group.findElement(By.xpath('.//button[.//span[@class="tl" and .="Releases"]]')));

  await clickWhenReady(`//table[@aria-label="Helm releases"]//tbody/tr[contains(., "${RELEASE}")]`, "the release listed");
  const detail = `//section[@aria-label="Release ${RELEASE}"]`;
  await driver.wait(until.elementLocated(By.xpath(`${detail}//pre[@aria-label="Values"]`)), 30_000);
  assert.match(await driver.findElement(By.xpath(`${detail}//pre[@aria-label="Values"]`)).getText(), /message: two/);

  await clickWhenReady(`${detail}//button[@role="tab" and starts-with(., "History")]`, "the History tab");
  await clickWhenReady(`${detail}//button[@aria-label="Roll back to revision 1"]`, "Roll back enabled once the access review answers");
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), /applies the manifests and values of revision 1 again/);
  await click(await dialog.findElement(By.xpath('.//button[.="Roll back release"]')));
  await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="status" and .="Rolled back to revision 1"]`)), 60_000);

  // One snapshot of the history, newest first, as the view reads it again after the rollback.
  let rows = [];
  await driver.wait(
    async () => {
      rows = await driver.executeScript(
        `return [...document.querySelectorAll('section[aria-label="Release ${RELEASE}"] table[aria-label="History"] tbody tr')]
           .map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))`,
      );
      return rows.length === 3;
    },
    30_000,
    "three revisions after the rollback",
  );
  assert.deepEqual(rows[0].slice(0, 2), ["3", "deployed"]);
  assert.equal(rows[0][5], "Rollback to 1");
  await clickWhenReady(`${detail}//button[@role="tab" and .="Values"]`, "the Values tab");
  await driver.wait(async () => /message: one/.test(await driver.findElement(By.xpath(`${detail}//pre[@aria-label="Values"]`)).getText()), 30_000, "the values of revision 1");
});
