// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the service e2e/fixtures/forward.yaml describes, whose pod answers "binnacle-forward-ok". The
// app runs in this container, so the test fetches through the forward itself.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { closeSettings, closeTab, startApp, stopApp } from "./support/app.mjs";

let driver;
const context = process.env.E2E_CONTEXT;
const NAME = "e2e-forward";
let port;

async function connect() {
  // The first file of a run starts the app cold, which takes more than 10 s to show Home.
  const button = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 30_000);
  await button.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
}

before(async () => {
  driver = await startApp();
  await connect();
});

// A forward left saved would start again with every later file.
after(async () => {
  await invoke("list_forwards")
    .then((forwards) => Promise.all(forwards.map(({ id }) => invoke("stop_forward", { id }))))
    .catch(() => {});
  await invoke("load_cluster_settings")
    .then((settings) => settings?.[context] && invoke("save_cluster_settings", { settings: { ...settings, [context]: { ...settings[context], forwards: [] } } }))
    .catch(() => {});
  await resetLayout().catch(() => {});
  await stopApp(driver);
});

/** Calls a command of the app as the webview does. */
function invoke(command, args = {}) {
  return driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(done, (e) => done({ error: String(e.message ?? e) }));`,
    command,
    args,
  );
}

async function resetLayout() {
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
}

/** The body the forward answers with, or the error code of a failed fetch. */
async function fetchThrough(localPort) {
  try {
    const response = await fetch(`http://127.0.0.1:${localPort}/`, { signal: AbortSignal.timeout(10_000) });
    return (await response.text()).trim();
  } catch (error) {
    return error.cause?.code ?? String(error);
  }
}

/** Polls until nothing answers on the port: the forward closes as its task stops. */
async function closed(localPort, why) {
  for (let attempt = 0; (await fetchThrough(localPort)) !== "ECONNREFUSED"; attempt++) {
    assert.ok(attempt < 50, why);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** The rows of the port forwards table, read in one snapshot as it refreshes. */
const rows = () =>
  driver.executeScript(`return [...document.querySelectorAll('section[aria-label="Port forwards"] tbody tr')].map((row) => [...row.cells].map((cell) => cell.textContent))`);

async function palette(text) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(text).perform();
}

test("forwards a service from its detail and fetches through it", async () => {
  await resetLayout();
  await palette(`${NAME} :service`);
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${NAME}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const forward = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Service ${NAME}"]//button[.="Port forward f"]`)), 30_000);
  await driver.wait(until.elementIsEnabled(forward), 10_000);
  await forward.click();

  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), new RegExp(`Service in default on ${context}`));
  // The Service declares one port, offered in a select of its ports.
  assert.equal(await dialog.findElement(By.xpath('.//label[contains(., "Remote port")]//select')).getAttribute("value"), "80");
  const local = await dialog.findElement(By.xpath('.//label[contains(., "Local port")]//input'));
  // The app suggests a free port: 8080 for 80 unless another program holds it.
  await driver.wait(async () => (await local.getAttribute("value")) !== "", 10_000, "a suggested local port");
  port = Number(await local.getAttribute("value"));
  assert.ok(port >= 1024, `${port} is not a privileged port`);
  assert.ok(await dialog.findElement(By.xpath('.//label[contains(., "Restore on launch")]//input')).isSelected());
  await dialog.findElement(By.xpath('.//button[.="Start forward"]')).click();

  await driver.wait(
    async () => (await rows()).some((cells) => cells[0] === "Active" && cells[1] === `localhost:${port}` && cells[2] === `svc/${NAME}:80`),
    10_000,
    "the forward is listed",
  );
  assert.equal(await fetchThrough(port), "binnacle-forward-ok");
  // The list refreshes with the pod the connection went through.
  await driver.wait(async () => (await rows()).some((cells) => cells[5].startsWith(`${NAME}-`)), 10_000, "the pod of the forward is listed");
  const saved = await invoke("load_cluster_settings");
  assert.deepEqual(saved[context].forwards, [{ namespace: "default", kind: "Service", name: NAME, port: 80, localPort: port }]);
});

test("closes the forward when the app quits, restores it on launch and closes it when stopped", async () => {
  // The layout is saved per cluster and reopens on its next connect: left with these tabs, it would cover the views of later files.
  await resetLayout();
  assert.ok(port, "the first test started a forward");
  await stopApp(driver);
  await closed(port, "the app quit closes the forward");

  driver = await startApp();
  await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]')), 30_000);
  await driver.wait(async () => (await invoke("list_forwards")).some?.((forward) => forward.localPort === port), 30_000, "the saved forward restarts");
  assert.equal(await fetchThrough(port), "binnacle-forward-ok");

  await palette("> show port forwards");
  await driver.actions().sendKeys(Key.ENTER).perform();
  const stop = await driver.wait(
    until.elementLocated(By.xpath(`//section[@aria-label="Port forwards"]//tr[td[.="localhost:${port}"]]//button[.="Stop"]`)),
    10_000,
  );
  await stop.click();
  await driver.wait(async () => (await rows()).every((cells) => cells[1] !== `localhost:${port}`), 10_000, "the forward is gone");
  await closed(port, "stopping closes the forward");
  // Stopped, it no longer starts on launch.
  await driver.wait(async () => ((await invoke("load_cluster_settings"))[context].forwards ?? []).length === 0, 10_000, "the forward is no longer saved");
  // Without a cluster the layout is saved too, and closing its last tab goes back to Home.
  await closeTab(driver, "Port forwards");
  await driver.wait(until.elementLocated(By.css(".home")), 10_000);
});

test("lists several forwards, saves one from its toggle, shows them in the cluster settings and stops them all", async () => {
  const start = () => invoke("start_forward", { context, forward: { namespace: "default", kind: "Service", name: NAME, port: 80, localPort: 0 } });
  const [first, second] = [await start(), await start()];
  assert.ok(first.localPort && second.localPort, `started: ${JSON.stringify([first, second])}`);
  const row = (localPort, list = '//section[@aria-label="Port forwards"]') => `${list}//tr[td[.="localhost:${localPort}"]]`;

  await connect();
  await resetLayout();
  await palette("> show port forwards");
  await driver.actions().sendKeys(Key.ENTER).perform();
  const heading = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Port forwards"]//h1')), 10_000);
  await driver.wait(async () => (await heading.getText()).includes(`2 running in ${context}`), 10_000, "the header counts the forwards");
  const open = await driver.wait(until.elementLocated(By.xpath(`${row(first.localPort)}//a[.="Open"]`)), 10_000);
  assert.equal(await open.getAttribute("href"), `http://localhost:${first.localPort}/`);

  // Started without saving, the toggle saves it to restore on launch.
  const toggle = await driver.findElement(By.xpath(`${row(first.localPort)}//input[@role="switch"]`));
  assert.equal(await toggle.isSelected(), false);
  await toggle.click();
  await driver.wait(
    async () => ((await invoke("load_cluster_settings"))[context].forwards ?? []).some((saved) => saved.localPort === first.localPort),
    10_000,
    "the toggle saves the forward",
  );

  // n starts a new forward from the palette, which lists the services.
  await driver.findElement(By.xpath(`${row(second.localPort)}/td[4]`)).click();
  await driver.actions().sendKeys("n").perform();
  const search = await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  assert.equal((await search.getAttribute("value")).trim(), ":service");
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(async () => (await driver.findElements(By.css('dialog[open] [role="combobox"]'))).length === 0, 10_000, "the palette closes");

  // The cluster's settings list its forwards, with the toggle as saved.
  await driver.findElement(By.css(".settings-toggle")).click();
  await driver.findElement(By.xpath(`//nav[@aria-label="Settings sections"]//button[.="${context}"]`)).click();
  const section = '//section[h3[.="Port forwards"]]';
  await driver.wait(until.elementLocated(By.xpath(row(second.localPort, section))), 10_000);
  assert.ok(await driver.findElement(By.xpath(`${row(first.localPort, section)}//input[@role="switch"]`)).isSelected());
  await closeSettings(driver);

  const stopAll = await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Port forwards"]//button[.="Stop all"]')), 10_000);
  await stopAll.click();
  const dialog = await driver.wait(until.elementLocated(By.css("dialog[open]")), 10_000);
  assert.match(await dialog.getText(), /Stop 2 port forwards\?/);
  await dialog.findElement(By.xpath('.//button[.="Stop all"]')).click();
  await driver.wait(async () => (await rows()).every((cells) => cells.length < 2), 10_000, "no forward is listed");
  await closed(first.localPort, "stopping all closes the first forward");
  await closed(second.localPort, "stopping all closes the second forward");
  assert.deepEqual((await invoke("load_cluster_settings"))[context].forwards ?? [], []);
});
