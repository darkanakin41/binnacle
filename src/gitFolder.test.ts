import { expect, test } from "vitest";
import { gitFolder } from "./gitFolder";

const url = (repoUrl: string, path = "apps/web", revision = "main") => gitFolder({ repoUrl, path, revision })?.url;

test("every address of a GitHub or GitLab repository leads to its folder over https", () => {
  for (const address of [
    "https://github.com/acme/ops",
    "https://github.com/acme/ops.git/",
    "https://me:secret@github.com/acme/ops.git",
    "git@github.com:acme/ops.git",
    "github.com:acme/ops",
    "ssh://git@github.com/acme/ops.git",
    "ssh://git@github.com:22/acme/ops.git",
    "https://GitHub.com/acme/ops",
  ])
    expect(url(address), address).toBe("https://github.com/acme/ops/tree/main/apps/web");
  expect(url("git@gitlab.com:acme/infra/ops.git")).toBe("https://gitlab.com/acme/infra/ops/-/tree/main/apps/web");
  expect(url("https://gitlab.example.com:8443/acme/ops")).toBe("https://gitlab.example.com:8443/acme/ops/-/tree/main/apps/web");
});

test("the folder and the revision read as Argo CD takes them", () => {
  const repo = "https://github.com/acme/ops";
  expect(url(repo, ".", "")).toBe(`${repo}/tree/HEAD`);
  expect(url(repo, "./apps//web/", "refs/heads/feature/x")).toBe(`${repo}/tree/feature/x/apps/web`);
  expect(url(repo, "my apps/web#1?", "v1")).toBe(`${repo}/tree/v1/my%20apps/web%231%3F`);
  // A range of tags is no page of the repository.
  expect(url(repo, "web", ">=1.0 <2")).toBe(`${repo}/tree/HEAD/web`);
  expect(url(repo, "web", "../../../other")).toBe(`${repo}/tree/HEAD/web`);
});

test("anything else has no link", () => {
  for (const address of [
    "",
    "https://git.example.com/acme/ops",
    "https://github.com.evil.example/acme/ops",
    "https://evil.example/github.com/acme/ops",
    "https://github.com@evil.example/acme/ops",
    "git@github.com@evil.example:acme/ops",
    "http://github.com/acme/ops",
    "file:///home/me/ops",
    "javascript:alert(1)",
    "ssh://git@gitlab.example.com:2222/acme/ops",
    "https://github.com/acme",
    "https://github.com/acme/ops/extra",
    "https://github.com/acme/%2e%2e%2fops",
    "oci://ghcr.io/acme/ops",
  ])
    expect(url(address), address).toBeUndefined();
  expect(url("https://github.com/acme/ops", "../other")).toBeUndefined();
});
