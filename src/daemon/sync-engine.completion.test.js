import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
const require = createRequire(import.meta.url);
const { SyncEngine } = require("./sync-engine");
const { fingerprint } = require("./project-sync");

let root, server, engine, store, file, bytes, transfers, completions, identityReads;
let completionStatus, generation, duringCompletion, duringTransfer, downloadStatus;
function makeEngine() {
  const instance = new SyncEngine({
    apiBase: `http://127.0.0.1:${server.address().port}`,
    config: {
      config: { get: key => store.get(key), set: (key, value) => store.set(key, value) },
      getSyncFolder: () => root,
    },
    keychain: {}, getDiskUsage: async () => ({}), downloadRetryBaseMs: 0,
  });
  instance.user = { id: 101 };
  instance.token = "synthetic-session";
  instance.on("error", () => {});
  return instance;
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-completion-"));
  store = new Map();
  bytes = Buffer.from("committed generated voiceover bytes");
  file = { id: 7, assetId: 7, name: "vo.wav", relativePath: "voice/vo.wav",
    size: bytes.length, clientId: 101, generation: "generation-a", projectName: "Voice" };
  transfers = completions = identityReads = 0;
  completionStatus = 503;
  downloadStatus = 200;
  generation = file.generation;
  duringCompletion = duringTransfer = null;
  server = http.createServer(async (req, res) => {
    if (req.url === "/bytes") {
      transfers++;
      await duringTransfer?.();
      res.writeHead(downloadStatus, { "content-length": bytes.length });
      return res.end(bytes);
    }
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/sync/manifest?version=2") return res.end(JSON.stringify({ files: [file] }));
    if (req.url.endsWith("/identity")) {
      identityReads++;
      return res.end(JSON.stringify({ assetId: 7, generation }));
    }
    if (req.url.endsWith("/complete")) {
      completions++;
      await duringCompletion?.();
      res.statusCode = completionStatus;
      return res.end(JSON.stringify(completionStatus === 200 ? { success: true } : { error: "ack unavailable" }));
    }
    if (req.url === "/api/sync/download/7")
      return res.end(JSON.stringify({ url: `${engine.apiBase}/bytes`, generation }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  engine = makeEngine();
});
afterEach(async () => {
  engine.projectSync.close();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

const dest = () => path.join(root, file.relativePath);
describe("committed file vs completion acknowledgement", () => {
  it.each([403, 503])("keeps real bytes and retries only acknowledgement after HTTP %s", async status => {
    completionStatus = status;
    const downloaded = await engine._downloadFileTracked(file);
    expect(downloaded).toMatchObject({ status: "downloaded", acknowledgement: "pending" });
    expect(fs.readFileSync(dest())).toEqual(bytes);
    expect(fs.existsSync(`${dest()}.part`)).toBe(false);
    expect(engine.getStatusSnapshot().completionAcknowledgements).toMatchObject([
      { relativePath: file.relativePath, state: "pending", error: expect.any(String) },
    ]);
    expect(transfers).toBe(1);
    expect(completions).toBe(1);

    // A new daemon instance reads the durable, scoped queue.
    engine = makeEngine();
    completionStatus = 200;
    const result = await engine._downloadFileTracked(file);
    expect(result).toMatchObject({ status: "present", acknowledgement: "confirmed" });
    expect(transfers).toBe(1);
    expect(completions).toBe(2);
    expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
    expect(fs.readFileSync(dest())).toEqual(bytes);
  });
  it("reports a saved file as local, not as a failed or pending transfer", async () => {
    const result = await engine.syncOnce();
    expect(result.downloaded).toBe(1);
    expect(engine.getStatusSnapshot()).toMatchObject({
      filesSynced: 1, filesPending: 0,
      projects: [{ localFiles: 1, pendingFiles: 0 }],
      completionAcknowledgements: [{ state: "pending" }],
    });
    completionStatus = 200;
    await engine.syncOnce();
    expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
    expect(engine.getStatusSnapshot().filesPending).toBe(0);
    expect(transfers).toBe(1);
  });
  it("preserves canonical download ownership and never substitutes an ack for it", async () => {
    const p = engine.projectSync;
    p.root = root; p.scope = p.context(); p.sessionToken = engine.token;
    p.key = "isolated-project-journal"; p.data = { projects: {}, queue: {}, downloads: {} };
    await engine._downloadFileTracked(file);
    const recorded = structuredClone(p.data.downloads[file.relativePath]);
    expect(recorded.sha256).toBe(fingerprint(dest()).sha256);
    completionStatus = 200;
    await engine._downloadFileTracked(file);
    expect(p.data.downloads[file.relativePath]).toEqual(recorded);
  });
  it("never acknowledges or replaces operator edits or unclaimed existing files", async () => {
    await engine._downloadFileTracked(file);
    fs.writeFileSync(dest(), Buffer.alloc(bytes.length, 88));
    completionStatus = 200;
    const result = await engine._downloadFileTracked(file);
    expect(result).toMatchObject({ status: "present", acknowledgement: "pending" });
    expect(completions).toBe(1);
    expect(transfers).toBe(1);
    expect(fs.readFileSync(dest())).toEqual(Buffer.alloc(bytes.length, 88));
    store.clear(); // no claim/ack queue for legacy existing bytes
    await engine._downloadFileTracked(file);
    expect(completions).toBe(1);
  });
  it("will not acknowledge stale generations, deleted downloads or fenced paths", async () => {
    await engine._downloadFileTracked(file);
    completionStatus = 200;
    generation = "generation-b";
    expect((await engine._downloadFileTracked(file)).acknowledgement).toBe("pending");
    expect(completions).toBe(1);
    generation = file.generation;
    const deleted = vi.spyOn(engine.projectSync.deletedDownloads, "deleted").mockReturnValue(true);
    expect((await engine._downloadFileTracked(file)).status).toBe("cloud-deleted");
    deleted.mockRestore();
    vi.spyOn(engine, "isLocalPathAvailable").mockReturnValue(false);
    await expect(engine._downloadFileTracked(file)).rejects.toThrow("fenced");
    expect(completions).toBe(1);
    expect(transfers).toBe(1);
    expect(fs.readFileSync(dest())).toEqual(bytes);
  });
  it("does not reuse acknowledgement state across accounts or folders", async () => {
    await engine._downloadFileTracked(file);
    engine.user = { id: 202 };
    expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
    await engine._downloadFileTracked(file);
    expect(completions).toBe(1);
    engine.user = { id: 101 };
    const previousRoot = root;
    const otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), "em-other-root-"));
    try {
      root = otherRoot;
      expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
    } finally {
      root = previousRoot; fs.rmSync(otherRoot, { recursive: true, force: true });
    }
  });
  it("coalesces acknowledgement retries without transferring again", async () => {
    await engine._downloadFileTracked(file);
    completionStatus = 200;
    await Promise.all([engine._downloadFileTracked(file), engine._downloadFileTracked(file)]);
    expect(completions).toBe(2);
    expect(transfers).toBe(1);
  });
  it("does not clear pending status if the session changes during acknowledgement", async () => {
    completionStatus = 200;
    duringCompletion = () => { engine.token = "new-session"; };
    expect((await engine._downloadFileTracked(file)).acknowledgement).toBe("pending");
    expect(engine.getStatusSnapshot().completionAcknowledgements).toHaveLength(1);
    expect(fs.readFileSync(dest())).toEqual(bytes);
  });
  it("still rejects changed generations before file promotion", async () => {
    generation = "wrong-generation";
    await expect(engine._downloadFileTracked(file)).rejects.toThrow("generation changed");
    expect(fs.existsSync(dest())).toBe(false);
    expect(completions).toBe(0);
    generation = file.generation;
    duringTransfer = () => { generation = "changed-during-transfer"; };
    await expect(engine._downloadFileTracked(file)).rejects.toThrow("generation changed");
    expect(fs.existsSync(dest())).toBe(false);
    expect(fs.existsSync(`${dest()}.part`)).toBe(false);
    expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
  });
  it("keeps actual failed downloads pending, without queuing a completion", async () => {
    downloadStatus = 404;
    await engine.syncOnce();
    expect(engine.getStatusSnapshot()).toMatchObject({
      filesPending: 1, completionAcknowledgements: [], projects: [{ localFiles: 0, pendingFiles: 1 }],
    });
    expect(fs.existsSync(dest())).toBe(false);
    expect(completions).toBe(0);
  });
  it("does not promote wrong-size downloads or acknowledge them", async () => {
    file.size += 1;
    await expect(engine._downloadFileTracked(file)).rejects.toThrow("size-mismatch");
    expect(fs.existsSync(dest())).toBe(false);
    expect(completions).toBe(0);
    expect(engine.getStatusSnapshot().completionAcknowledgements).toEqual([]);
  });
});
