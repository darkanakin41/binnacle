// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the ConfigMaps that e2e/fixtures/provenance.yaml describes, one as Helm labels its objects, and
// labels one as the field manager e2e-operator.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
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

test("an object Helm installed shows Deployed by Helm and its release", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-helm-release :configmap").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "e2e-helm-release")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();

  const block = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="ConfigMap e2e-helm-release"] dl.prov')), 30_000);
  const text = await block.getAttribute("textContent");
  assert.match(text, /Deployed byHelm e2e-chart/);
  assert.match(text, /Medium · annotation meta\.helm\.sh\/release-name/);
  assert.match(text, /Managed byNone found/);
});

// Settings opened without a link folds the rules again, even after a link opened them.
async function unfold() {
  const summary = await driver.wait(until.elementLocated(By.xpath('//details[summary[.="Provenance rules"]]/summary')), 10_000);
  assert.equal(await driver.executeScript("return arguments[0].parentElement.open", summary), false, "the rules start folded");
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", summary);
  await summary.click();
}

test("an object only its field manager names says who manages it is a guess, and opens the provenance rules", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys("e2e-provenance-guess :configmap").perform();
  await driver.wait(until.elementLocated(By.xpath('//*[@role="option" and @aria-selected="true" and contains(., "e2e-provenance-guess")]')), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();

  const guess = await driver.wait(until.elementLocated(By.css('section.detail[aria-label="ConfigMap e2e-provenance-guess"] section[aria-label="Provenance guess"]')), 30_000);
  assert.match(await guess.getAttribute("textContent"), /The last field manager was e2e-operator/);
  const rule = await guess.findElement(By.xpath('.//button[.="Add a provenance rule"]'));
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", rule);
  await rule.click();
  await driver.wait(until.elementLocated(By.xpath(`//nav[@aria-label="Settings sections"]//button[@aria-current="page" and .="${process.env.E2E_CONTEXT}"]`)), 10_000);
  // The link unfolds the rules.
  assert.ok(await (await driver.wait(until.elementLocated(By.css('form[aria-label="Add rule"]')), 10_000)).isDisplayed());
  await closeSettings(driver);
});

test("an object only kubectl or the cluster wrote, such as a Node, says no guess", async () => {
  for (const [name, kind] of [["e2e-provenance-kubectl", "ConfigMap"], [`${process.env.E2E_CONTEXT}-server-0`, "Node"]]) {
    await resetLayout();
    await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
    await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
    await driver.actions().sendKeys(`${name} :${kind.toLowerCase()}`).perform();
    // `:node` also finds the CSINode of the same name, so the option is picked by its exact kind.
    const option = await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and contains(., "${name}") and .//small[.="${kind}" or starts-with(., "${kind} ")]]`)), 30_000);
    await option.click();

    // The guess renders with the Managed by block, so the block shows when the guess would.
    const detail = `section.detail[aria-label="${kind} ${name}"]`;
    await driver.wait(until.elementLocated(By.css(`${detail} dl.prov`)), 30_000);
    assert.equal((await driver.findElements(By.css(`${detail} section[aria-label="Provenance guess"]`))).length, 0, `no guess on ${kind} ${name}`);
  }
});

test("a custom rule from Settings reaches the detection, which the test against a resource shows", async () => {
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${process.env.E2E_CONTEXT}"]`)).click();
  await unfold();
  const add = await driver.wait(until.elementLocated(By.css('form[aria-label="Add rule"]')), 10_000);
  await add.findElement(By.css('input[aria-label="Key"]')).sendKeys("app.kubernetes.io/managed-by");
  await add.findElement(By.css('input[aria-label="Value"]')).sendKeys("Helm");
  await add.findElement(By.css('input[aria-label="Shows as"]')).sendKeys("E2E chart");
  await add.findElement(By.xpath('.//button[.="Add rule"]')).click();

  const check = await driver.findElement(By.css('form[aria-label="Test against a resource"]'));
  await check.findElement(By.css('input[aria-label="Kind to test"]')).sendKeys("ConfigMap");
  await check.findElement(By.css('input[aria-label="Object to test"]')).sendKeys("default/e2e-helm-release");
  await check.findElement(By.xpath('.//button[.="Test"]')).click();
  try {
    // Custom rules run before the built-in Helm annotation rule.
    const block = await driver.wait(until.elementLocated(By.css(".cpage dl.prov")), 30_000);
    assert.match(await block.getAttribute("textContent"), /Deployed byE2E chart/);
  } finally {
    // Leaves the saved settings as the other e2e files expect them.
    // The Test click leaves the button half hidden at the top of the page. WebKitWebDriver does not scroll a partly
    // visible element, and its centre is then under the cluster tabs, which take the click.
    const remove = await driver.findElement(By.css('button[aria-label="Remove rule label app.kubernetes.io/managed-by=Helm"]'));
    await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", remove);
    await remove.click();
    await closeSettings(driver);
  }
});

test("a global rule from Settings > General applies to every cluster, after the rules of the cluster", async () => {
  const click = async (element) => {
    await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
    await element.click();
  };
  const section = (name) => driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${name}"]`));
  await (await driver.wait(until.elementLocated(By.css(".settings-toggle")), 10_000)).click();
  await click(await section("General"));
  const add = await driver.wait(until.elementLocated(By.css('form[aria-label="Add rule"]')), 10_000);
  await add.findElement(By.css('input[aria-label="Key"]')).sendKeys("app.kubernetes.io/managed-by");
  await add.findElement(By.css('input[aria-label="Value"]')).sendKeys("Helm");
  await add.findElement(By.css('input[aria-label="Shows as"]')).sendKeys("E2E global");
  await click(await add.findElement(By.xpath('.//button[.="Add rule"]')));
  try {
    await click(await section(process.env.E2E_CONTEXT));
    await unfold();
    await driver.wait(until.elementLocated(By.xpath('//table[contains(@class, "rules")]//tr[td[.="E2E global"] and td[.="Global"]]')), 10_000);
    const check = await driver.findElement(By.css('form[aria-label="Test against a resource"]'));
    await check.findElement(By.css('input[aria-label="Kind to test"]')).sendKeys("ConfigMap");
    await check.findElement(By.css('input[aria-label="Object to test"]')).sendKeys("default/e2e-helm-release");
    await click(await check.findElement(By.xpath('.//button[.="Test"]')));
    const block = await driver.wait(until.elementLocated(By.css(".cpage dl.prov")), 30_000);
    assert.match(await block.getAttribute("textContent"), /Deployed byE2E global/);
  } finally {
    // Leaves the saved settings as the other e2e files expect them.
    await click(await section("General"));
    await click(await driver.wait(until.elementLocated(By.css('button[aria-label="Remove rule label app.kubernetes.io/managed-by=Helm"]')), 10_000));
    await closeSettings(driver);
  }
});
