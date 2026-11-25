import type { ComponentProps, MouseEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";

type Props = Omit<ComponentProps<"a">, "href" | "target" | "rel" | "onClick"> & { href: string };

// The webview does not open target="_blank" links, so the system browser does, and only for http and https.
export function openExternal(href: string) {
  const { protocol } = new URL(href);
  if (protocol !== "http:" && protocol !== "https:") throw new Error(`Refusing to open a ${protocol} link`);
  return openUrl(href);
}

export function ExternalLink({ href, ...rest }: Props) {
  const open = (e: MouseEvent) => {
    e.preventDefault();
    void openExternal(href);
  };
  return <a {...rest} href={href} target="_blank" rel="noreferrer" onClick={open} />;
}
