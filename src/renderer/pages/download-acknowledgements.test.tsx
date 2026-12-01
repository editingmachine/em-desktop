import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DownloadAcknowledgements } from "./Dashboard";
import type { SyncStatus } from "../types";

describe("desktop acknowledgement status", () => {
  it("does not add a warning for completed acknowledgements or older binaries", () => {
    expect(renderToStaticMarkup(<DownloadAcknowledgements status={null} />)).toBe("");
    expect(renderToStaticMarkup(<DownloadAcknowledgements status={{} as SyncStatus} />)).toBe("");
  });
  it("distinguishes pending acknowledgements from missing files", () => {
    const html = renderToStaticMarkup(<DownloadAcknowledgements status={{
      completionAcknowledgements: [{ relativePath: "voice/vo.wav", state: "pending", error: "HTTP 503" }],
    } as SyncStatus} />);
    expect(html).toContain("Files saved locally");
    expect(html).toContain("server acknowledgement");
    expect(html).toContain("separate from downloads still needed");
    expect(html).toContain("Saved files will not be downloaded again");
    expect(html).toContain("voice/vo.wav");
    expect(html).toContain("HTTP 503");
  });
});
