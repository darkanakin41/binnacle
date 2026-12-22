// `make soak`: opens one view of the built app on the k3d cluster, leaves it running for MINUTES and prints the memory
// of the web process and of the app every 30 s, to find a view whose memory grows. Not an *.e2e.mjs file, so
// `make e2e` and `make ci` leave it out.
import { execFileSync } from "node:child_process";
import { By, Key, until } from "selenium-webdriver";
import { startApp, stopApp } from "./support/app.mjs";

const VIEW = process.env.VIEW ?? "logs";
const MINUTES = Number(process.env.MINUTES ?? 20);
const NAV = '//nav[@aria-label="Resources"]';

/** Resident memory in MB of the processes whose executable ends with `/name`; ps -C misses names past 15 characters. */
function rss(name) {
  const kb = execFileSync("ps", ["-eo", "rss=,args="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, command]) => command?.endsWith(`/${name}`))
    .map(([size]) => Number(size));
  return Math.round(kb.reduce((sum, next) => sum + next, 0) / 1024);
}

const driver = await startApp();
try {
  const connect = await driver.wait(until.elementLocated(By.xpath('//li[contains(@class, "hcard")]//button[.="Connect" or .="Open"]')), 10_000);
  await connect.click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Resources"]')), 30_000);
  // The default layout, one pane, as the e2e tests start from.
  await driver.findElement(By.css('button[popovertarget="ws-layouts"]')).click();
  await driver.findElement(By.xpath('//button[normalize-space()="Reset to default"]')).click();
  await driver.wait(async () => (await driver.findElements(By.css(".dv-groupview"))).length === 1, 10_000, "one pane after the reset");
  await openView();
  // Counts the DOM changes, which tells how often the view renders.
  await driver.executeScript(
    "window.soakMutations = 0; new MutationObserver((records) => { window.soakMutations += records.length; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })",
  );

  const started = Date.now();
  const samples = [];
  for (;;) {
    const minute = (Date.now() - started) / 60_000;
    // The DOM nodes, and the IPC callbacks still registered: a channel or a call never answered stays among them.
    const [dom, callbacks, mutations] = await driver.executeScript(
      "const mutations = window.soakMutations; window.soakMutations = 0; return [document.getElementsByTagName('*').length, window.__TAURI_INTERNALS__.callbacks.size, mutations]",
    );
    const sample = { minute, web: rss("WebKitWebProcess"), app: rss("binnacle"), dom };
    samples.push(sample);
    console.log(`soak ${VIEW} t=${minute.toFixed(1)}m web=${sample.web}MB app=${sample.app}MB dom=${dom} callbacks=${callbacks} mutations=${mutations}`);
    if (minute >= MINUTES) break;
    await driver.sleep(30_000);
  }
  // The first two minutes fill the caches and the buffers, so the slope starts after them.
  const steady = samples.filter(({ minute }) => minute >= 2);
  const slope = (key) => {
    const n = steady.length;
    const mx = steady.reduce((sum, s) => sum + s.minute, 0) / n;
    const my = steady.reduce((sum, s) => sum + s[key], 0) / n;
    const num = steady.reduce((sum, s) => sum + (s.minute - mx) * (s[key] - my), 0);
    const den = steady.reduce((sum, s) => sum + (s.minute - mx) ** 2, 0);
    return den ? num / den : 0;
  };
  const [first, last] = [samples[0], samples.at(-1)];
  console.log(
    `soak result view=${VIEW} minutes=${last.minute.toFixed(1)} web ${first.web}->${last.web}MB slope=${slope("web").toFixed(2)}MB/min` +
      ` app ${first.app}->${last.app}MB slope=${slope("app").toFixed(2)}MB/min dom ${first.dom}->${last.dom}`,
  );
} finally {
  await stopApp(driver);
}

async function sidebar(name) {
  const item = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[.//span[@class="tl" and .="${name}"]]`)), 30_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", item);
  await item.click();
}

async function openPod(pod) {
  await driver.actions().keyDown(Key.CONTROL).sendKeys("k").keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('dialog[open] [role="combobox"]')), 10_000);
  await driver.actions().sendKeys(`${pod} :pod`).perform();
  await driver.wait(until.elementLocated(By.xpath(`//*[@role="option" and @aria-selected="true" and contains(., "${pod}")]`)), 30_000);
  await driver.actions().sendKeys(Key.ENTER).perform();
}

async function openView() {
  switch (VIEW) {
    case "logs": {
      // The logs of every pod of the busy logger, wrapped, with a search on.
      await sidebar("Deployments");
      // A click while the list still re-renders can miss the row, so it clicks again until the detail offers the logs.
      await driver.wait(async () => {
        const cell = await driver.findElements(By.xpath('//*[@role="grid" and @aria-label="Deployments"]//td[.="e2e-soak-logger"]'));
        if (cell.length > 0) {
          await driver.executeScript("arguments[0].scrollIntoView({ block: 'center' })", cell[0]);
          await cell[0].click().catch(() => {});
        }
        await driver.sleep(1_000);
        return (await driver.findElements(By.xpath('//section[@aria-label="Deployment e2e-soak-logger"]//button[.="Logs l"]'))).length > 0;
      }, 90_000, "the Logs button of the deployment");
      await driver.findElement(By.xpath('//section[@aria-label="Deployment e2e-soak-logger"]//button[.="Logs l"]')).click();
      // New lines re-render the log, so it is found again before each key rather than held.
      const log = 'section.logv[aria-label="Logs of deployment/e2e-soak-logger"] [role="log"]';
      const press = async (key) => {
        await driver.executeScript(`document.querySelector('${log}').focus()`);
        await driver.actions().sendKeys(key).perform();
      };
      await driver.wait(async () => (await driver.findElements(By.css(".logv-line"))).length > 0, 60_000, "log lines");
      await press("w");
      await driver.findElement(By.css('input[aria-label="Search the logs"]')).sendKeys("needle");
      // The search pauses following at its match; End follows again, with the search kept.
      await press(Key.END);
      return;
    }
    case "pods":
      // Every namespace; the Makefile scales a deployment up and down meanwhile.
      await sidebar("Pods");
      await driver.wait(until.elementLocated(By.css('[role="grid"][aria-label="Pods"] td.name')), 30_000);
      return;
    case "overview": {
      const head = await driver.wait(until.elementLocated(By.xpath(`${NAV}//button[@aria-expanded][span[@class="tl" and .="Cluster"]]`)), 30_000);
      if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
      await sidebar("Overview");
      return;
    }
    case "metrics":
      await openPod("e2e-shell");
      await (await driver.wait(until.elementLocated(By.xpath('//section[contains(@class, "detail")]//*[@role="tab" and .="Metrics"]')), 30_000)).click();
      return;
    case "shell": {
      // A shell that prints a line ten times a second.
      await openPod("e2e-shell");
      await (await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Pod e2e-shell"]//button[.="Shell s"]')), 30_000)).click();
      await driver.wait(until.elementLocated(By.xpath('//section[@aria-label="Shell in pod/e2e-shell"]//*[@role="status" and .="Connected"]')), 30_000);
      await driver.findElement(By.css(".shv-tty")).click();
      await driver.actions().sendKeys("while true; do date; sleep 0.1; done", Key.ENTER).perform();
      return;
    }
    case "idle":
      // The Overview after connecting: only the context bar and the sidebar update.
      return;
    default:
      throw new Error(`unknown VIEW ${VIEW}`);
  }
}
