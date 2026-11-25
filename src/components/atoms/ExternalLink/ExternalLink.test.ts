import { beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, openExternal } from "./ExternalLink";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

describe("ExternalLink", () => {
  beforeEach(() => vi.mocked(openUrl).mockClear());

  it("opens a click in the system browser instead of the webview", () => {
    const link = ExternalLink({ href: "http://localhost:8080", children: "Open" });
    const preventDefault = vi.fn();
    link.props.onClick({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
  });

  it("opens https links", async () => {
    await openExternal("https://kubernetes.io/docs/");
    expect(openUrl).toHaveBeenCalledWith("https://kubernetes.io/docs/");
  });

  it.each(["file:///etc/passwd", "javascript:alert(1)", "mailto:a@b.c", "not a url"])("refuses %s", (href) => {
    expect(() => openExternal(href)).toThrow();
    expect(openUrl).not.toHaveBeenCalled();
  });
});
