import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  describeChromiumVersionMismatch,
  readPuppeteerChromeVersion,
} from "@/logic/chromium-version";
import { renderPdf } from "@/report/pdf";

const puppeteerMocks = vi.hoisted(() => ({
  close: vi.fn(),
  launch: vi.fn(),
  page: {} as Record<string, ReturnType<typeof vi.fn>>,
  version: vi.fn(),
}));

vi.mock("puppeteer", () => ({
  default: { launch: puppeteerMocks.launch },
  PUPPETEER_REVISIONS: { chrome: "149.0.7827.22" },
}));

describe("renderPdf", () => {
  beforeEach(() => {
    puppeteerMocks.close.mockReset();
    puppeteerMocks.launch.mockReset();
    puppeteerMocks.version.mockReset();
    puppeteerMocks.version.mockResolvedValue("HeadlessChrome/149.0.7827.22");
    puppeteerMocks.page = {
      on: vi.fn(),
      pdf: vi.fn(async () => new TextEncoder().encode("%PDF-1.4")),
      setContent: vi.fn(async () => undefined),
      setJavaScriptEnabled: vi.fn(async () => undefined),
      setRequestInterception: vi.fn(async () => undefined),
    };
    puppeteerMocks.launch.mockResolvedValue({
      close: puppeteerMocks.close,
      newPage: async () => puppeteerMocks.page,
      version: puppeteerMocks.version,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test("warns when the launched Chromium major differs from Puppeteer's Chrome", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    puppeteerMocks.version.mockResolvedValue("HeadlessChrome/131.0.6778.85");

    const pdf = await renderPdf("<p>report</p>");

    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain("major 131");
    expect(warn.mock.calls[0]?.[0]).toContain("Chrome 149.0.7827.22");
  });

  test("does not warn when the majors match", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    puppeteerMocks.version.mockResolvedValue("HeadlessChrome/149.0.7827.0");

    await renderPdf("<p>report</p>");

    expect(warn).not.toHaveBeenCalled();
  });

  test("renders with JavaScript off and lets only data: URLs load", async () => {
    await renderPdf("<p>report</p>");

    const { on, setContent, setJavaScriptEnabled, setRequestInterception } =
      puppeteerMocks.page;
    expect(setJavaScriptEnabled).toHaveBeenCalledWith(false);
    expect(setRequestInterception).toHaveBeenCalledWith(true);
    expect(setJavaScriptEnabled?.mock.invocationCallOrder[0]).toBeLessThan(
      setContent?.mock.invocationCallOrder[0] ?? 0,
    );
    expect(on).toHaveBeenCalledWith("request", expect.any(Function));
    const onRequest = on?.mock.calls[0]?.[1] as (request: unknown) => void;
    const request = (url: string, handled = false) => ({
      abort: vi.fn(async () => undefined),
      continue: vi.fn(async () => undefined),
      isInterceptResolutionHandled: () => handled,
      url: () => url,
    });

    const font = request("data:font/woff2;base64,AAAA");
    const remote = request("https://issuer.example/logo.png");
    const local = request("file:///etc/passwd");
    const handled = request("https://issuer.example/x", true);
    for (const r of [font, remote, local, handled]) onRequest(r);

    expect(font.continue).toHaveBeenCalledOnce();
    expect(font.abort).not.toHaveBeenCalled();
    expect(remote.abort).toHaveBeenCalledOnce();
    expect(local.abort).toHaveBeenCalledOnce();
    expect(remote.continue).not.toHaveBeenCalled();
    expect(handled.abort).not.toHaveBeenCalled();
    expect(handled.continue).not.toHaveBeenCalled();
  });

  test("keeps the Chromium sandbox outside the container image", async () => {
    vi.stubEnv("PUPPETEER_NO_SANDBOX", "");
    await renderPdf("<p>report</p>");

    const [launchOptions] = puppeteerMocks.launch.mock.calls[0] ?? [];
    expect(launchOptions.args).not.toContain("--no-sandbox");
  });

  test("launches Chromium without its sandbox when the image sets PUPPETEER_NO_SANDBOX=1", async () => {
    vi.stubEnv("PUPPETEER_NO_SANDBOX", "1");
    const pdf = await renderPdf("<p>report</p>");

    expect(puppeteerMocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--no-sandbox"]),
      }),
    );
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(puppeteerMocks.close).toHaveBeenCalledOnce();
  });

  test("points to the system Chromium, not pnpm rebuild, when PUPPETEER_EXECUTABLE_PATH is set", async () => {
    vi.stubEnv("PUPPETEER_EXECUTABLE_PATH", "/usr/bin/chromium");
    puppeteerMocks.launch.mockRejectedValue(new Error("spawn ENOENT"));

    const rendering = renderPdf("<p>report</p>");

    await expect(rendering).rejects.toThrow("/usr/bin/chromium");
    await expect(rendering).rejects.not.toThrow("pnpm rebuild");
  });

  test("suggests rebuilding puppeteer when it uses its bundled Chromium", async () => {
    vi.stubEnv("PUPPETEER_EXECUTABLE_PATH", "");
    puppeteerMocks.launch.mockRejectedValue(new Error("spawn ENOENT"));

    await expect(renderPdf("<p>report</p>")).rejects.toThrow("pnpm rebuild");
  });
});

describe("Chromium version check", () => {
  test.each([
    ["HeadlessChrome/131.0.6778.85", "149.0.7827.22", true],
    ["Chrome/149.0.7827.22", "149.0.7827.22", false],
    ["HeadlessChrome/149.0.1.2", "149.0.7827.22", false],
    ["HeadlessChrome/150.0.1.2", "149.0.7827.22", true],
    ["unknown", "149.0.7827.22", false],
    ["HeadlessChrome/131.0.6778.85", undefined, false],
  ])(
    "%s against Puppeteer's Chrome %s: warns %s",
    (actual, expected, warns) => {
      expect(
        describeChromiumVersionMismatch(actual, expected) !== undefined,
      ).toBe(warns);
    },
  );

  test("reads the Chrome version from Puppeteer's own revision metadata", async () => {
    const actual = await vi.importActual<Record<string, unknown>>("puppeteer");
    const revisions = actual.PUPPETEER_REVISIONS as { chrome?: unknown };

    expect(revisions.chrome).toMatch(/^\d+\./);
    expect(readPuppeteerChromeVersion(actual)).toBe(revisions.chrome);
    // with puppeteer mocked, the same reader sees the mocked metadata
    const mocked = await import("puppeteer");
    expect(readPuppeteerChromeVersion(mocked)).toBe("149.0.7827.22");
  });
});
