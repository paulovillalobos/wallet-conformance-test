/**
 * Unit tests for the headless PID authorization in AuthorizeDefaultStep.
 *
 * Verifies that:
 * - The headless browser verifies TLS certificates unless unsafe TLS was
 *   explicitly configured (network.tls_reject_unauthorized = false).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Config } from "@/types";

import { startCallbackServer } from "@/logic/callback-server";
import { createQuietLogger } from "@/logic/logs";
import { AuthorizeDefaultStep } from "@/step/issuance/authorize-step";

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

const { mockLaunch } = vi.hoisted(() => ({ mockLaunch: vi.fn() }));

vi.mock("puppeteer", () => ({
  default: { launch: mockLaunch },
}));

vi.mock("@/logic/callback-server", () => ({
  startCallbackServer: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const redirectUri = "http://localhost:3001/cb";

const makeConfig = (tlsRejectUnauthorized: boolean): Config =>
  ({
    issuance: { callback_port: 3001 },
    logging: {
      log_file: "",
      log_file_format: "json",
      log_format: "pretty",
      log_level: "silent",
    },
    network: {
      max_retries: 1,
      timeout: 10,
      tls_reject_unauthorized: tlsRejectUnauthorized,
      user_agent: "test",
    },
    steps_mapping: { mapping: {} },
    trust: { trust_anchor_entity_configuration_url: "" },
    trust_anchor: { port: 3000, ta_url: "http://localhost:3000" },
    wallet: {
      backup_storage_path: "./backup",
      credentials_storage_path: "./credentials",
      wallet_version: "1.0",
    },
  }) as unknown as Config;

function runHeadlessPidFlow(tlsRejectUnauthorized: boolean) {
  const step = new AuthorizeDefaultStep(
    makeConfig(tlsRejectUnauthorized),
    createQuietLogger(),
  );
  return step.handlePidFlow({
    authorizeUrl: "https://issuer.example.com/authorize?request_uri=x",
    callbackPort: 3001,
    redirectUri,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AuthorizeDefaultStep headless PID authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CONFIG_AUTHORIZE_HEADLESS", "1");
    vi.mocked(startCallbackServer).mockReturnValue(new Promise(() => {}));
    mockLaunch.mockRejectedValue(new Error("launch stopped by test"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("TLS certificate verification", () => {
    it("keeps certificate verification on when tls_reject_unauthorized is true", async () => {
      await expect(runHeadlessPidFlow(true)).rejects.toThrow(
        "launch stopped by test",
      );

      expect(mockLaunch).toHaveBeenCalledOnce();
      const [launchOptions] = mockLaunch.mock.calls[0] ?? [];
      expect(launchOptions.acceptInsecureCerts).toBe(false);
      expect(launchOptions.args).not.toContain("--ignore-certificate-errors");
    });

    it("accepts invalid certificates only when tls_reject_unauthorized is false", async () => {
      await expect(runHeadlessPidFlow(false)).rejects.toThrow(
        "launch stopped by test",
      );

      const [launchOptions] = mockLaunch.mock.calls[0] ?? [];
      expect(launchOptions.acceptInsecureCerts).toBe(true);
    });
  });
});
