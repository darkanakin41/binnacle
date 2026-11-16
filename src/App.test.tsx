import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { ClusterList } from "./App";

const noop = () => {};

test("lists each context with its server", () => {
  const html = renderToString(
    <ClusterList
      clusters={[
        { context: "lab-admin", server: "https://lab.example:6443" },
        { context: "orphan", server: null },
      ]}
      connections={{}}
      onConnect={noop}
    />,
  );
  expect(html).toBe(
    '<ul aria-label="Clusters" class="cluster-list">' +
      '<li><span class="cluster-name">lab-admin</span><span class="cluster-server">https://lab.example:6443</span>' +
      '<button type="button" class="btn default sm">Connect</button></li>' +
      '<li><span class="cluster-name">orphan</span><button type="button" class="btn default sm">Connect</button></li>' +
      "</ul>",
  );
});

test("shows the version of a connected context", () => {
  const html = renderToString(
    <ClusterList
      clusters={[{ context: "lab", server: null }]}
      connections={{ lab: { version: "v1.35.5+k3s1" } }}
      onConnect={noop}
    />,
  );
  expect(html).toContain('<span class="cluster-version">v1.35.5+k3s1</span>');
});

test("offers to log in again with the exec plugin error", () => {
  const html = renderToString(
    <ClusterList
      clusters={[{ context: "lab", server: null }]}
      connections={{ lab: { error: { kind: "login", message: "token expired, run aws sso login" } } }}
      onConnect={noop}
    />,
  );
  expect(html).toContain('<span role="alert">token expired, run aws sso login</span>');
  expect(html).toContain(">Log in again</button>");
});
