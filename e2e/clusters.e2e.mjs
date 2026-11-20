// Drives the built app through tauri-driver; `make e2e` builds it and points KUBECONFIG at the k3d cluster only.
// Not named *.test.mjs, so Vitest leaves it to `make e2e`.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import { Builder, By, until } from "selenium-webdriver";

const application = process.env.BINNACLE_APP;
let tauriDriver;
let driver;

function driverListening() {
  return new Promise((resolve) => {
    const socket = connect(4444, "127.0.0.1", () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

before(async () => {
  tauriDriver = spawn("tauri-driver", [], { stdio: "inherit" });
  for (let attempt = 0; !(await driverListening()); attempt++) {
    assert.ok(attempt < 50, "tauri-driver did not listen on 4444");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // tauri-driver listens before WebKitWebDriver behind it does, so the first sessions can be refused.
  for (let attempt = 1; !driver; attempt++) {
    try {
      driver = await new Builder()
        .withCapabilities({ browserName: "wry", "tauri:options": { application } })
        .usingServer("http://127.0.0.1:4444/")
        .build();
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
});

after(async () => {
  await driver?.quit();
  tauriDriver?.kill();
});

test("lists the kubeconfig contexts", async () => {
  const list = await driver.wait(until.elementLocated(By.css('ul[aria-label="Clusters"] li')), 10_000);
  await driver.wait(until.elementIsVisible(list), 10_000);
  const names = await driver.findElements(By.css('ul[aria-label="Clusters"] .cluster-name'));
  assert.deepEqual(await Promise.all(names.map((name) => name.getText())), [process.env.E2E_CONTEXT]);
});
