// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the Deployment, the Service and the Ingress e2e/fixtures/forward.yaml describes, and the Certificate of
// e2e/fixtures/certificate.yaml that issues the Ingress's TLS Secret.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const NAME = "e2e-forward";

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

async function click(element) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", element);
  await element.click();
}

test("from a Service, the Relations tab follows the path to its Ingress and opens its pods", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :service`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();

  const detail = `//section[@aria-label="Service ${NAME}"]`;
  await click(await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="tab" and .="Relations"]`)), 30_000));
  const relations = `${detail}//section[@aria-label="Relations"]`;
  await driver.wait(until.elementLocated(By.xpath(`${relations}//button[.="Ingress ${NAME}"]`)), 30_000);
  // Read in one snapshot: the chain renders once the lists return.
  const chain = await driver.executeScript(
    `return [...document.evaluate(arguments[0], document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue.querySelectorAll(".link")].map((link) => link.textContent)`,
    relations,
  );
  assert.equal(chain[0], `Deployment ${NAME}`);
  assert.match(chain[1], new RegExp(`^ReplicaSet ${NAME}-`));
  assert.ok(chain.includes(`Service ${NAME}`), JSON.stringify(chain));
  const pod = chain.find((link) => link.startsWith(`Pod ${NAME}-`));
  assert.ok(pod, JSON.stringify(chain));

  await click(await driver.findElement(By.xpath(`${relations}//button[.="${pod}"]`)));
  await driver.wait(until.elementLocated(By.css(`section.detail[aria-label="${pod}"]`)), 30_000);
});

test("the Overview of a Service shows its relations up to the Certificate, and Graph opens the Relations tab", async () => {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${NAME} :service`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();

  const detail = `//section[@aria-label="Service ${NAME}"]`;
  const relations = `${detail}//section[@aria-label="Relations"]`;
  // The chain reads its objects once it scrolls into view.
  const section = await driver.wait(until.elementLocated(By.xpath(relations)), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", section);
  await driver.wait(until.elementLocated(By.xpath(`${relations}//button[.="Certificate e2e-cert"]`)), 30_000);
  await click(await driver.findElement(By.xpath(`${relations}//button[.="Graph"]`)));
  await driver.wait(until.elementLocated(By.xpath(`${detail}//*[@role="tab" and .="Relations" and @aria-selected="true"]`)), 10_000);
});
