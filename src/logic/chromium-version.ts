import { z } from "zod";

// Puppeteer records the Chrome build it is released and tested with in its
// revision metadata (PUPPETEER_REVISIONS, exported but not typed).
const puppeteerRevisionsSchema = z.object({ chrome: z.string() });

/**
 * Compares the major version of the Chromium that was launched with the Chrome
 * Puppeteer expects. The Docker image uses Alpine's chromium package, which
 * cannot be pinned to an old build, so the two can drift apart. Both the PDF
 * report and the headless authorization check it.
 *
 * @param browserVersion - Browser.version(), e.g. "HeadlessChrome/131.0.6778.85"
 * @param expectedChrome - Puppeteer's Chrome revision, e.g. "149.0.7827.22"
 * @returns A warning when the majors differ; undefined when they match or
 * either version cannot be read
 */
export function describeChromiumVersionMismatch(
  browserVersion: string,
  expectedChrome: string | undefined,
): string | undefined {
  const actualMajor = /\/(\d+)\./.exec(browserVersion)?.[1];
  const expectedMajor = /^(\d+)\./.exec(expectedChrome ?? "")?.[1];
  if (!actualMajor || !expectedMajor || actualMajor === expectedMajor) {
    return undefined;
  }

  return `Chromium ${browserVersion} (major ${actualMajor}) differs from the Chrome ${expectedChrome} (major ${expectedMajor}) this Puppeteer version expects; if the PDF report or the headless authorization fails, use a Chromium ${expectedMajor} build (PUPPETEER_EXECUTABLE_PATH) or a Puppeteer release made for Chromium ${actualMajor}.`;
}

/**
 * @param puppeteerModule - The imported puppeteer module namespace
 * @returns The Chrome version in Puppeteer's revision metadata, or undefined
 * if this Puppeteer release no longer exports it.
 */
export function readPuppeteerChromeVersion(
  puppeteerModule: unknown,
): string | undefined {
  const revisions = puppeteerRevisionsSchema.safeParse(
    (puppeteerModule as Record<string, unknown>).PUPPETEER_REVISIONS,
  );
  return revisions.success ? revisions.data.chrome : undefined;
}
