// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
// `make e2e` creates the pod e2e/fixtures/shell-pod.yaml describes: busybox, so the shell falls back to sh.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

let driver;
const POD = "e2e-shell";
const SHELL = `section.shv[aria-label="Shell in pod/${POD}"]`;

before(async () => {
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

/** Opens the detail of the pod in a fresh layout, and clicks a button of its header. */
async function clickInDetail(label) {
  await resetLayout();
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${POD} :pod`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${POD}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const button = await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Pod ${POD}"]//button[.="${label}"]`)), 30_000);
  await button.click();
}

/** Waits until the shell the app opened is connected, and focuses it. */
async function connected() {
  await driver.wait(until.elementLocated(By.xpath(`//section[@aria-label="Shell in pod/${POD}"]//*[@role="status" and .="Connected"]`)), 30_000);
  await driver.findElement(By.css(`${SHELL} .shv-tty`)).click();
}

async function openShell() {
  await clickInDetail("Shell");
  await connected();
}

/** The text on the terminal screen, rows joined. */
const screen = () => driver.executeScript(`return document.querySelector('${SHELL} .xterm-rows').textContent.replaceAll("\\u00a0", " ")`);

/** Types `command` and waits for `expected` on the screen; the command line never holds `expected`, as it is echoed. */
async function run(command, expected) {
  await driver.actions().sendKeys(command, Key.ENTER).perform();
  await driver.wait(async () => (await screen()).includes(expected), 20_000, `${expected} after ${command}`);
  return screen();
}

test("opens a shell, runs a command and sees the output, and Alt+digit goes to the shell", async () => {
  await openShell();
  const shown = await run("echo shell=$0 sum=$((40+2)) pid=$$ end", "sum=42");
  assert.match(shown, /shell=sh sum=42/);
  const pid = shown.match(/pid=(\d+) end/)?.[1];
  assert.ok(pid, shown);

  // The window's shortcuts never see it: the terminal echoes the Escape the shell received.
  await driver.executeScript("window.__altDigits = []; window.addEventListener('keydown', (e) => e.altKey && window.__altDigits.push(e.code))");
  await driver.actions().sendKeys("cat -v", Key.ENTER).keyDown(Key.ALT).sendKeys("1").keyUp(Key.ALT).sendKeys(Key.ENTER).perform();
  await driver.wait(async () => (await screen()).includes("^[1"), 10_000, "Alt+1 in the shell");
  assert.deepEqual(await driver.executeScript("return window.__altDigits"), []);
  await driver.actions().keyDown(Key.CONTROL).sendKeys("c").keyUp(Key.CONTROL).perform();

  // Closing the view closes the session: the first shell hangs up, as a second one sees.
  await openShell();
  await run(`while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; echo gone-$((${pid}+0))`, `gone-${pid}`);
});

test("a debug container opens a shell that sees the processes of the container it goes beside", async () => {
  await clickInDetail("Debug");
  // The node has the image already: the pod runs it.
  const start = await driver.wait(until.elementLocated(By.xpath('//dialog[@open]//button[.="Start debug container"]')), 10_000);
  await start.click();
  await connected();
  // The pod sleeps, and the debug container runs /bin/sh.
  await run("tr '\\0' ' ' < /proc/1/cmdline; echo sum=$((40+2))", "sleep infinity sum=42");
});
