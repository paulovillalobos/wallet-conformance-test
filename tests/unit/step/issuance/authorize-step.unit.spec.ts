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
import {
  AuthorizeDefaultStep,
  headlessTimeoutError,
} from "@/step/issuance/authorize-step";

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

const { mockLaunch } = vi.hoisted(() => ({ mockLaunch: vi.fn() }));

vi.mock("puppeteer", () => ({
  default: { launch: mockLaunch },
  PUPPETEER_REVISIONS: { chrome: "149.0.7827.22" },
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

/**
 * Minimal Puppeteer browser double: the page stays on `currentUrl` and shows
 * no login, consent or IdP-selection elements.
 */
function makeFakeBrowser(
  currentUrl: string,
  version = "HeadlessChrome/149.0.7827.22",
) {
  const page = {
    $: vi.fn().mockResolvedValue(null),
    evaluate: vi.fn(),
    goto: vi.fn().mockResolvedValue(undefined),
    keyboard: { press: vi.fn() },
    setDefaultTimeout: vi.fn(),
    url: vi.fn(() => currentUrl),
    waitForNavigation: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 10)),
    ),
  };
  return {
    close: vi.fn().mockResolvedValue(undefined),
    newPage: vi.fn().mockResolvedValue(page),
    version: vi.fn().mockResolvedValue(version),
  };
}

function runHeadlessPidFlow(
  tlsRejectUnauthorized: boolean,
  logger = createQuietLogger(),
) {
  const step = new AuthorizeDefaultStep(
    makeConfig(tlsRejectUnauthorized),
    logger,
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

  describe("Chromium sandbox", () => {
    it.each(["", "1"])(
      "keeps the Chromium sandbox (PUPPETEER_NO_SANDBOX=%j)",
      async (noSandbox) => {
        vi.stubEnv("PUPPETEER_NO_SANDBOX", noSandbox);
        await expect(runHeadlessPidFlow(true)).rejects.toThrow(
          "launch stopped by test",
        );

        const [launchOptions] = mockLaunch.mock.calls[0] ?? [];
        expect(launchOptions.args).not.toContain("--no-sandbox");
        expect(launchOptions.args).not.toContain("--disable-setuid-sandbox");
      },
    );
  });

  describe("Chromium launch errors", () => {
    it("says how to allow the sandbox when the runtime blocks it, without turning it off", async () => {
      mockLaunch.mockRejectedValue(
        new Error(
          "Failed to launch the browser process! [0101/000000.000000:FATAL:zygote_host_impl_linux.cc(128)] Failed to move to new namespace: PID namespaces supported, Network namespace supported, but failed: errno = Operation not permitted",
        ),
      );

      const error = await runHeadlessPidFlow(true).catch((e: unknown) => e);

      expect(error).toMatchObject({
        code: "CHROMIUM_SANDBOX_UNAVAILABLE",
        name: "ToolError",
      });
      expect((error as Error).message).toContain(
        "--security-opt seccomp=<profile.json>",
      );
      expect(mockLaunch).toHaveBeenCalledOnce();
    });

    it("keeps any other launch error as CHROMIUM_LAUNCH_FAILED", async () => {
      const error = await runHeadlessPidFlow(true).catch((e: unknown) => e);

      expect(error).toMatchObject({
        code: "CHROMIUM_LAUNCH_FAILED",
        name: "ToolError",
      });
    });
  });

  describe("callback server lifecycle", () => {
    it("closes the callback server when the browser fails to launch", async () => {
      await expect(runHeadlessPidFlow(true)).rejects.toThrow(
        "launch stopped by test",
      );

      const [, , signal] = vi.mocked(startCallbackServer).mock.calls[0] ?? [];
      expect(signal, "callback server must receive a signal").toBeDefined();
      expect(signal?.aborted, "callback server must be closed").toBe(true);
    });

    it("fails fast and closes the browser when the callback server fails while the browser runs", async () => {
      vi.stubEnv("CONFIG_AUTHORIZE_HEADLESS_TIMEOUT_MS", "60000");
      const browser = makeFakeBrowser("https://issuer.example.com/login");
      mockLaunch.mockResolvedValue(browser);
      vi.mocked(startCallbackServer).mockReturnValue(
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("bind failed")), 50),
        ),
      );

      await expect(runHeadlessPidFlow(true)).rejects.toThrow("bind failed");
      await vi.waitFor(() => expect(browser.close).toHaveBeenCalledWith(), {
        timeout: 2000,
      });
    });
  });

  describe("redirect detection", () => {
    it("does not treat another loopback page (local IdP) as the callback", async () => {
      vi.stubEnv("CONFIG_AUTHORIZE_HEADLESS_TIMEOUT_MS", "200");
      const browser = makeFakeBrowser("http://localhost:8000/login");
      mockLaunch.mockResolvedValue(browser);

      await expect(runHeadlessPidFlow(true)).rejects.toThrow(
        "Headless authorize timed out",
      );
      expect(browser.close).toHaveBeenCalledWith();
    });

    it("completes when the browser reaches the PAR redirect_uri", async () => {
      const browser = makeFakeBrowser(
        `${redirectUri}?code=mock-code&iss=https%3A%2F%2Fissuer.example.com&state=mock-state`,
      );
      mockLaunch.mockResolvedValue(browser);
      const callback = {
        code: "mock-code",
        iss: "https://issuer.example.com",
        state: "mock-state",
      };
      vi.mocked(startCallbackServer).mockResolvedValue(callback);

      await expect(runHeadlessPidFlow(true)).resolves.toEqual({
        authorizeResponse: callback,
        iss: callback.iss,
      });
      await vi.waitFor(() => expect(browser.close).toHaveBeenCalledWith(), {
        timeout: 2000,
      });
    });
  });

  describe("Chromium version", () => {
    async function headlessInfoLines(version: string) {
      const browser = makeFakeBrowser(`${redirectUri}?code=c`, version);
      mockLaunch.mockResolvedValue(browser);
      vi.mocked(startCallbackServer).mockResolvedValue({
        code: "c",
        iss: "https://issuer.example.com",
        state: "s",
      });
      const logger = createQuietLogger();
      const info = vi.spyOn(logger, "info");
      vi.spyOn(logger, "withTag").mockReturnValue(logger);
      await runHeadlessPidFlow(true, logger);
      await vi.waitFor(() => expect(browser.close).toHaveBeenCalledWith(), {
        timeout: 2000,
      });
      return info.mock.calls.map((call) => String(call[0]));
    }

    it("warns when the launched Chromium major differs from Puppeteer's Chrome, as the PDF report does", async () => {
      const lines = await headlessInfoLines("HeadlessChrome/142.0.7444.59");

      expect(
        lines.some(
          (line) =>
            line.startsWith("Headless authorization: ") &&
            line.includes("major 142") &&
            line.includes("Chrome 149.0.7827.22"),
        ),
      ).toBe(true);
    });

    it("does not warn when the majors match", async () => {
      const lines = await headlessInfoLines("HeadlessChrome/149.0.7827.0");

      expect(
        lines.some((line) => line.includes("Headless authorization: ")),
      ).toBe(false);
    });
  });
});

describe("headless authorization that stays at a login form", () => {
  const loginPage = (url: string, text: string) => ({
    $: vi.fn().mockResolvedValue({}),
    evaluate: vi.fn().mockResolvedValue(text),
    url: () => url,
  });

  it("is a tool error at the demo IdP, whose credentials the tool sends by default", async () => {
    const error = await headlessTimeoutError(
      loginPage("https://cie-provider.example.org/login", "Login"),
      100,
      true,
    );
    expect(error.name).toBe("ToolError");
  });

  it("is a tool error at the demo IdP also when the operator set credentials", async () => {
    const error = await headlessTimeoutError(
      loginPage("https://cie-provider.example.org/login", "Login"),
      100,
      true,
      true,
    );
    expect(error.name).toBe("ToolError");
  });

  it("is a tool error when the IdP refuses the demo credentials the operator left unset", async () => {
    for (const text of [
      "Invalid username or password.",
      "Credenziali non valide",
      "Please enter a correct username and password.",
    ]) {
      const error = await headlessTimeoutError(
        loginPage("https://idp.issuer.example/login", text),
        100,
        true,
        false,
      );
      expect(error.name).toBe("ToolError");
    }
  });

  it("is a tool error that names the refusal when an IdP refuses the credentials the operator set", async () => {
    const error = await headlessTimeoutError(
      loginPage(
        "https://idp.issuer.example/login",
        "Invalid username or password.",
      ),
      100,
      true,
      true,
    );
    expect(error.name).toBe("ToolError");
    expect(error.code).toBe("IDP_LOGIN_FAILED");
    expect(error.message).toContain(
      "the IdP refused the credentials set in CONFIG_IDP_USERNAME",
    );
  });

  it("reads CONFIG_IDP_PASSWORD to tell whether the operator set credentials", async () => {
    vi.stubEnv("CONFIG_IDP_PASSWORD", "operator-secret");
    const error = await headlessTimeoutError(
      loginPage(
        "https://idp.issuer.example/login",
        "Invalid username or password.",
      ),
      100,
      true,
    );
    vi.unstubAllEnvs();
    expect(error.code).toBe("IDP_LOGIN_FAILED");
    expect(error.message).toContain(
      "the IdP refused the credentials set in CONFIG_IDP_USERNAME",
    );
  });

  it("is a tool error when a login form without a credentials error stays, with or without the operator's credentials", async () => {
    for (const credentialsConfigured of [false, true]) {
      const error = await headlessTimeoutError(
        loginPage("https://idp.issuer.example/login", "Accedi"),
        100,
        true,
        credentialsConfigured,
      );
      expect(error.name).toBe("ToolError");
      expect(error.code).toBe("IDP_LOGIN_FAILED");
    }
  });

  it("is a tool error when the login never reaches a form the tool can fill (QR code or app flows)", async () => {
    for (const credentialsConfigured of [false, true]) {
      const error = await headlessTimeoutError(
        {
          $: vi.fn().mockResolvedValue(null),
          evaluate: vi.fn().mockResolvedValue("Inquadra il QR code"),
          url: () => "https://idp.issuer.example/qr",
        },
        100,
        false,
        credentialsConfigured,
      );
      expect(error.name).toBe("ToolError");
      expect(error.code).toBe("HEADLESS_AUTHORIZE_TIMEOUT");
    }
  });
});
