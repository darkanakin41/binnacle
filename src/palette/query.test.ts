import { expect, test } from "vitest";
import { parseQuery } from "./query";

test("searches the plain text", () => {
  expect(parseQuery("  open-web ")).toEqual({ command: false, text: "open-web" });
  expect(parseQuery("")).toEqual({ command: false, text: "" });
});

test("narrows by kind, cluster and namespace in any order", () => {
  expect(parseQuery("@homelab web :deploy ns:apps")).toEqual({
    command: false,
    text: "web",
    kind: "deploy",
    cluster: "homelab",
    namespace: "apps",
  });
});

test("keeps the last of a repeated prefix and ignores a prefix with no value yet", () => {
  expect(parseQuery(":pod :svc web")).toMatchObject({ kind: "svc", text: "web" });
  expect(parseQuery("web : @ ns:")).toEqual({ command: false, text: "web" });
});

test("runs a command after >, prefixes included in its text", () => {
  expect(parseQuery("> theme :light")).toEqual({ command: true, text: "theme :light" });
  expect(parseQuery(">")).toEqual({ command: true, text: "" });
});
