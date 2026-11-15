import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { ClusterList } from "./App";

test("lists each context with its server", () => {
  const html = renderToString(
    <ClusterList
      clusters={[
        { context: "lab-admin", server: "https://lab.example:6443" },
        { context: "orphan", server: null },
      ]}
    />,
  );
  expect(html).toBe(
    '<ul aria-label="Clusters" class="cluster-list">' +
      '<li><span class="cluster-name">lab-admin</span><span class="cluster-server">https://lab.example:6443</span></li>' +
      '<li><span class="cluster-name">orphan</span></li>' +
      "</ul>",
  );
});
