/**
 * Unit tests for the OAuth2 authorization callback server.
 *
 * Verifies that aborting the authorization closes the server right away
 * (the port is released) instead of keeping it bound until the timeout.
 */

import * as net from "node:net";
import { describe, expect, it } from "vitest";

import { startCallbackServer } from "@/logic/callback-server";

async function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => resolve(true));
    });
  });
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

describe("startCallbackServer", () => {
  it("closes the server and rejects as soon as the signal is aborted", async () => {
    const port = await getFreePort();
    const controller = new AbortController();
    const callback = startCallbackServer(port, 2000, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(canBind(port), "server should be listening").resolves.toBe(
      false,
    );

    controller.abort();

    await expect(callback).rejects.toThrow("authorization was aborted");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(canBind(port), "port should be released").resolves.toBe(true);
  });

  it("rejects without listening when the signal is already aborted", async () => {
    const port = await getFreePort();
    const controller = new AbortController();
    controller.abort();

    await expect(
      startCallbackServer(port, 2000, controller.signal),
    ).rejects.toThrow("authorization was aborted");
    await expect(canBind(port)).resolves.toBe(true);
  });
});

describe("startCallbackServer on a busy port", () => {
  it("rejects with a ToolError, a problem of the run and not of the issuer", async () => {
    const port = await getFreePort();
    const blocker = net.createServer();
    await new Promise<void>((resolve) =>
      blocker.listen(port, "127.0.0.1", resolve),
    );
    try {
      await expect(startCallbackServer(port, 2000)).rejects.toMatchObject({
        code: "CALLBACK_PORT_UNAVAILABLE",
        name: "ToolError",
      });
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});
