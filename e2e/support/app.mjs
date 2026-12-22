// Starts the built app through tauri-driver; `make e2e` builds it and points KUBECONFIG at the k3d cluster only.
// The e2e files run one at a time (--test-concurrency=1) because tauri-driver always listens on 4444.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { Builder, By, until } from "selenium-webdriver";

let tauriDriver;

function listening(port) {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

export async function startApp() {
  // A group of its own, so stopApp can stop WebKitWebDriver with it.
  tauriDriver = spawn("tauri-driver", [], { stdio: "inherit", detached: true });
  for (let attempt = 0; !(await listening(4444)); attempt++) {
    assert.ok(attempt < 50, "tauri-driver did not listen on 4444");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // tauri-driver listens before WebKitWebDriver behind it does, so the first sessions can be refused.
  for (let attempt = 1; ; attempt++) {
    try {
      return await new Builder()
        .withCapabilities({ browserName: "wry", "tauri:options": { application: process.env.BINNACLE_APP } })
        .usingServer("http://127.0.0.1:4444/")
        .build();
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

// A driver left running keeps the port, and node --test, busy after a failed test whose session is gone. The next
// startApp needs the port free, so this waits for the driver to exit.
export async function stopApp(driver) {
  try {
    await driver?.quit();
  } finally {
    const child = tauriDriver;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      signalGroup(child, "SIGTERM");
      const force = setTimeout(() => signalGroup(child, "SIGKILL"), 5_000);
      await exited;
      clearTimeout(force);
      // tauri-driver kills WebKitWebDriver and exits without waiting for it, so the old one can still hold 4445,
      // and the next WebKitWebDriver would fail to listen there.
      for (let attempt = 0; await listening(4445); attempt++) {
        assert.ok(attempt < 50, "WebKitWebDriver did not release 4445");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
}

function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group already exited.
  }
}

/** Shows Home, the first of the cluster tabs. */
export async function goHome(driver) {
  // A window that just opened has drawn nothing yet.
  const home = By.xpath('//*[@role="tablist" and @aria-label="Cluster tabs"]/button[1]');
  await (await driver.wait(until.elementLocated(home), 30_000)).click();
}

/** Shows the workspace of the first connected cluster. */
export async function goToCluster(driver) {
  await driver.findElement(By.xpath('//*[@role="tablist" and @aria-label="Cluster tabs"]/button[2]')).click();
}

/** Closes a tab of the workspace, which is saved with the layout and would cover the views of the next e2e file. */
export async function closeTab(driver, title) {
  await driver.findElement(By.xpath(`//span[@class="ws-tab" and normalize-space()="${title}"]/span[contains(@class, "ws-tab-close")]`)).click();
}

export const closeSettings = (driver) => closeTab(driver, "Settings");
