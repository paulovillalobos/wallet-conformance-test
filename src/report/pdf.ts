import type { Browser } from "puppeteer";

import puppeteer, * as puppeteerModule from "puppeteer";

import {
  describeChromiumVersionMismatch,
  readPuppeteerChromeVersion,
} from "@/logic/chromium-version";

export async function renderPdf(html: string): Promise<Buffer> {
  let browser: Browser | undefined;

  try {
    browser = await puppeteer.launch({
      // Container runtimes (Docker's default seccomp profile) block the
      // namespaces Chromium's sandbox needs, so it cannot start there. The
      // image sets PUPPETEER_NO_SANDBOX=1; everywhere else the sandbox stays on,
      // since the report renders strings supplied by the entity under test.
      args:
        process.env.PUPPETEER_NO_SANDBOX === "1"
          ? ["--no-sandbox", "--disable-setuid-sandbox"]
          : [],
      headless: true,
    });

    const versionWarning = describeChromiumVersionMismatch(
      await browser.version(),
      readPuppeteerChromeVersion(puppeteerModule),
    );
    if (versionWarning) {
      console.warn(`PDF report: ${versionWarning}`);
    }

    const page = await browser.newPage();
    // The report carries strings from the target (names, error messages).
    // Its styles are inline and its print layout needs no script, so the
    // page runs no JavaScript and loads nothing but data: URLs.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (request.isInterceptResolutionHandled()) return;
      if (request.url().startsWith("data:")) {
        void request.continue();
      } else {
        void request.abort();
      }
    });
    await page.setContent(html, { waitUntil: "load" });

    const pdfData = await page.pdf({
      format: "A4",
      printBackground: true,
    });

    return Buffer.from(pdfData);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // The Docker image uses the system Chromium (PUPPETEER_EXECUTABLE_PATH) and
    // skips the bundled download, so rebuilding puppeteer cannot help there.
    const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
    const hint = executablePath
      ? `Ensure the Chromium at ${executablePath} (PUPPETEER_EXECUTABLE_PATH) is installed and starts.`
      : `Ensure puppeteer's bundled Chromium was downloaded correctly (run "pnpm rebuild puppeteer" if needed).`;

    throw new Error(`Unable to render PDF report: ${message}. ${hint}`, {
      cause: error,
    });
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}
