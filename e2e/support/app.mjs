// Starts the built app through tauri-driver; `make e2e` builds it and points KUBECONFIG at the k3d cluster only.
// The e2e files run one at a time (--test-concurrency=1) because tauri-driver always listens on 4444.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { Builder } from "selenium-webdriver";

let tauriDriver;

function driverListening() {
  return new Promise((resolve) => {
    const socket = connect(4444, "127.0.0.1", () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

export async function startApp() {
  tauriDriver = spawn("tauri-driver", [], { stdio: "inherit" });
  for (let attempt = 0; !(await driverListening()); attempt++) {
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

export async function stopApp(driver) {
  await driver?.quit();
  tauriDriver?.kill();
}
