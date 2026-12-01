import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { renderPdf } from "@/report/pdf";

const puppeteerMocks = vi.hoisted(() => ({
  close: vi.fn(),
  launch: vi.fn(),
}));

vi.mock("puppeteer", () => ({
  default: { launch: puppeteerMocks.launch },
}));

describe("renderPdf", () => {
  beforeEach(() => {
    puppeteerMocks.close.mockReset();
    puppeteerMocks.launch.mockReset();
    puppeteerMocks.launch.mockResolvedValue({
      close: puppeteerMocks.close,
      newPage: async () => ({
        pdf: async () => new TextEncoder().encode("%PDF-1.4"),
        setContent: async () => undefined,
      }),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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
