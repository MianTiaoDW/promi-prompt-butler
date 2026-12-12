import type { CSSProperties } from "react";
import cloud from "../../website/cloud.webp";
import sky from "../../website/sky.webp";

// The workbench can also be mounted in a web page's shadow root.
function extensionAsset(path: string) {
  return typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function" && path.startsWith("/")
    ? chrome.runtime.getURL(path.slice(1))
    : path;
}

export const cloudUrl = extensionAsset(cloud);
export const skyStyle = { "--sky-image": `url("${extensionAsset(sky)}")` } as CSSProperties;
