// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// The resource list of pods on the k3d cluster: kube-system runs coredns, traefik and the k3s helper pods.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;

before(async () => {
  driver = await startApp();
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
});

after(() => stopApp(driver));

const GRID = '[role="grid"][aria-label="Pods"]';
const names = () =>
  driver.executeScript(
    `return [...document.querySelectorAll('${GRID} tbody tr[aria-rowindex] td.name')].map((cell) => cell.textContent)`,
  );

test("opens the pods of the cluster from the sidebar", async () => {
  // Start from one pane whatever an earlier run saved, so no earlier tab of the pod covers the list.
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
  const pods = await driver.wait(until.elementLocated(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')), 30_000);
  await pods.click();
  await driver.wait(async () => (await names()).length > 2, 30_000, "pods listed");
  assert.ok((await names()).some((name) => name.startsWith("coredns-")));
});

test("filters the pods by text", async () => {
  const filter = await driver.findElement(By.css('input[aria-label="Filter Pods"]'));
  await filter.sendKeys("coredns");
  await driver.wait(async () => {
    const shown = await names();
    return shown.length === 1 && shown[0].startsWith("coredns-");
  }, 10_000, "only coredns left");
  await filter.sendKeys(Key.chord(Key.CONTROL, "a"), Key.BACK_SPACE);
  await driver.wait(async () => (await names()).length > 2, 10_000, "every pod back");
});

test("filters the pods by name:, says where an empty filter ran, and clears it with Esc", async () => {
  const filter = await driver.findElement(By.css('input[aria-label="Filter Pods"]'));
  await filter.sendKeys("name:coredns");
  await driver.wait(async () => {
    const shown = await names();
    return shown.length === 1 && shown[0].startsWith("coredns-");
  }, 10_000, "only coredns left");
  await filter.sendKeys(" ns:no-such-namespace");
  const empty = await driver.wait(until.elementLocated(By.xpath('//h3[.="No Pods match name:coredns ns:no-such-namespace"]')), 10_000);
  assert.match(await empty.findElement(By.xpath("./following-sibling::p")).getText(), /^The filter ran on \d+ Pods in all namespaces of /);
  await filter.sendKeys(Key.ESCAPE);
  await driver.wait(async () => (await names()).length > 2, 10_000, "every pod back");
  assert.equal(await filter.getAttribute("value"), "");
});

test("sorts the pods by name both ways", async () => {
  const NAME = '//*[@role="grid" and @aria-label="Pods"]//th//button[@class="sort" and starts-with(normalize-space(), "Name")]';
  const header = await driver.findElement(By.xpath(NAME));
  const sortedBy = async (descending) => {
    const shown = await names();
    const expected = [...shown].sort();
    if (descending) expected.reverse();
    return JSON.stringify(shown) === JSON.stringify(expected);
  };
  await header.click();
  await driver.wait(() => sortedBy(false), 10_000, "names ascending");
  await driver.findElement(By.xpath(NAME)).click();
  await driver.wait(() => sortedBy(true), 10_000, "names descending");
  const th = await driver.findElement(By.css(`${GRID} th[aria-sort]`));
  assert.equal(await th.getAttribute("aria-sort"), "descending");
});

test("opens the detail of a pod beside the list, which stays visible and selected", async () => {
  // Sorted descending, coredns may sit below the fold of the pane. WebKitWebDriver clicks cells, not table rows.
  const cell = await driver.findElement(By.xpath(`//*[@role="grid" and @aria-label="Pods"]//td[contains(., "coredns-")]`));
  // getText reads only the visible text, and the cell may sit below the fold.
  const name = await cell.getAttribute("textContent");
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell);
  await cell.click();
  const detail = await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="Pod ${name}"]`)), 10_000);
  // The node and the owning ReplicaSet are read from the full object, so they show once it loaded.
  await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Related"]//button[contains(., "ReplicaSet")]`)), 30_000);
  assert.match(await detail.getText(), /kube-system/);

  const row = await cell.findElement(By.xpath("./.."));
  assert.equal(await row.getAttribute("aria-selected"), "true");
  assert.ok(await cell.isDisplayed(), "the list stays visible");
  // The grid may be wider than its pane and scroll sideways, so this measures the pane that scrolls it.
  const [list, pane] = await driver.executeScript(
    "return [document.querySelector(arguments[0]).parentElement, document.querySelector(arguments[1])].map((e) => e.getBoundingClientRect().toJSON())",
    GRID,
    `section.detail[aria-label="Pod ${name}"]`,
  );
  assert.ok(pane.x >= list.x + list.width, "the detail sits right of the list");
});

test("shows the live object of the open pod as YAML, and copies it", async () => {
  const detail = await driver.findElement(By.css("section.detail"));
  const uid = await detail.findElement(By.xpath('.//section[@aria-label="Metadata"]//dt[.="UID"]/following-sibling::dd')).getText();
  await detail.findElement(By.xpath('.//button[@role="tab" and .="YAML"]')).click();
  const yaml = await driver.wait(until.elementLocated(By.css('section.detail .cm-content[aria-label^="YAML of Pod coredns-"]')), 10_000);
  const text = await yaml.getText();
  // WebKitWebDriver reads the editor lines without line breaks.
  assert.match(text, /^apiVersion: v1\s*kind: Pod\s*metadata:/);
  assert.match(text, new RegExp(`uid: ${uid}`));
  assert.match(text, /namespace: kube-system/);
  assert.doesNotMatch(text, /managedFields/);

  // The webview may refuse the clipboard; the status says which.
  await detail.findElement(By.xpath('.//button[.="Copy"]')).click();
  const status = await detail.findElement(By.css('.yaml [role="status"]'));
  await driver.wait(async () => (await status.getText()) === "Copied", 5_000, "the YAML copied");
});

test("groups the pods by owner, and a group expands to its pods", async () => {
  // One pane with only the pod list, whatever the earlier tests left open.
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
  await driver.findElement(By.xpath('//nav[@aria-label="Resources"]//button[.//span[@class="tl" and .="Pods"]]')).click();
  // The toolbar gains the Status chips with the first rows, which may move a click sent before.
  await driver.wait(async () => (await names()).length > 2, 30_000, "pods listed");
  const view = (choice) => By.xpath(`//*[@role="dialog" and @aria-label="View of Pods"]//*[@role="radiogroup" and @aria-label="Group"]//label[normalize-space()="${choice}"]`);
  await driver.findElement(By.css(".rlist-view")).click();
  await driver.wait(until.elementIsVisible(driver.findElement(view("By owner"))), 5_000);
  await driver.findElement(view("By owner")).click();
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  const tree = '//*[@role="treegrid" and @aria-label="Pods"]';
  const owner = await driver.wait(until.elementLocated(By.xpath(`${tree}//tr[@aria-level="1"]/td[contains(., "ReplicaSet coredns-")]`)), 10_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", owner);
  await owner.click();
  await driver.wait(until.elementLocated(By.xpath(`${tree}//tr[@aria-level="2"]/td[starts-with(., "coredns-")]`)), 10_000);
  await driver.findElement(By.css(".rlist-view")).click();
  await driver.wait(until.elementIsVisible(driver.findElement(view("Flat"))), 5_000);
  await driver.findElement(view("Flat")).click();
  await driver.wait(until.elementLocated(By.css(GRID)), 10_000);
});
