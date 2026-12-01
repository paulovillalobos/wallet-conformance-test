import { SDJwt } from "@sd-jwt/core";
import { digest } from "@sd-jwt/crypto-nodejs";
import { importJWK, SignJWT } from "jose";
import crypto from "node:crypto";

import { DcqlClaimPath, VpTokenOptions } from "@/types";

/**
 * Disclosure digests embedded in an SD-JWT payload (or in a disclosure value),
 * kept apart by where SD-JWT places them: an object property's digest goes in
 * that object's `_sd` array (SD-JWT draft-22 §4.2.4.1), an array element's
 * digest goes in the array as `{"...": digest}` (§4.2.4.2).
 */
export interface EmbeddedDisclosureDigests {
  arrayElements: string[];
  /** Objects in arrays that have a `...` key next to other keys. */
  malformedArrayElements: number;
  /** Each object with an `_sd` array: its digests and its plain claims. */
  objectLevels: { digests: string[]; plainClaims: string[] }[];
  objectProperties: string[];
}

interface PresentationFrameObject {
  [key: string]: PresentationFrameValue;
}

type PresentationFrameValue = boolean | PresentationFrameObject;

/**
 * Collects the disclosure digests of an SD-JWT payload, or of a disclosure
 * value, into the two places SD-JWT puts them.
 *
 * @param value - The SD-JWT payload, or the value of a disclosure
 * @param found - Accumulator, so several values can be collected together
 * @returns The digests found, by location
 */
export function collectDisclosureDigests(
  value: unknown,
  found: EmbeddedDisclosureDigests = {
    arrayElements: [],
    malformedArrayElements: 0,
    objectLevels: [],
    objectProperties: [],
  },
): EmbeddedDisclosureDigests {
  if (Array.isArray(value)) {
    for (const item of value) {
      const isObject = item && typeof item === "object" && !Array.isArray(item);
      const keys = isObject ? Object.keys(item) : [];
      // §7.1 step 3.2.2: "array elements that are objects with one key,
      // that key being ... and referring to a string"
      if (keys.length === 1 && keys[0] === "...") {
        const digest = (item as Record<string, unknown>)["..."];
        if (typeof digest === "string") found.arrayElements.push(digest);
        continue;
      }
      if (keys.includes("...")) found.malformedArrayElements += 1;
      collectDisclosureDigests(item, found);
    }
  } else if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const sd = (value as Record<string, unknown>)._sd;
    if (Array.isArray(sd)) {
      const digests = sd.filter((d): d is string => typeof d === "string");
      found.objectProperties.push(...digests);
      found.objectLevels.push({
        digests,
        plainClaims: entries
          .map(([key]) => key)
          .filter((key) => key !== "_sd" && key !== "_sd_alg"),
      });
    }
    for (const [key, child] of entries) {
      if (key !== "_sd" || !Array.isArray(child)) {
        collectDisclosureDigests(child, found);
      }
    }
  }
  return found;
}

/**
 * Creates a VP Token SD-JWT by combining the provided SD-JWT with a Key Binding JWT (KB-JWT).
 * @param param0
 * @returns
 */
export async function createVpTokenSdJwt(
  options: Omit<VpTokenOptions, "dcqlQuery" | "responseUri">,
): Promise<string> {
  const sdJwt = await SDJwt.fromEncode(options.credential, digest);
  const selectedDisclosures = await sdJwt.getPresentDisclosures(
    createPresentationFrame(options.dcqlClaimPaths ?? []),
    digest,
  );
  const selectedDisclosureEncodings = new Set(
    selectedDisclosures.map((disclosure) => disclosure.encode()),
  );
  const selectiveSdJwt = new SDJwt({
    disclosures: (sdJwt.disclosures ?? []).filter((disclosure) =>
      selectedDisclosureEncodings.has(disclosure.encode()),
    ),
    jwt: sdJwt.jwt,
  }).encodeSDJwt();

  const sd_hash = crypto
    .createHash("sha256")
    .update(selectiveSdJwt)
    .digest("base64url");

  // Use dpop key for the key binding JWT (wallet holder's key)
  const dpopPrivateKey = await importJWK(options.dpopJwk, "ES256");
  const kbJwt = await new SignJWT({
    nonce: options.nonce,
    sd_hash,
  })
    .setProtectedHeader({
      alg: "ES256",
      typ: "kb+jwt",
    })
    .setAudience(options.client_id)
    .setIssuedAt()
    .sign(dpopPrivateKey);

  // <Issuer-signed JWT>~<Disclosure 1>~...~<Disclosure N>~<KB-JWT>

  return `${selectiveSdJwt}${kbJwt}`;
}

/**
 * Checks that the disclosures of an SD-JWT match the digests embedded in its
 * payload, as SD-JWT draft-22 §7.1 requires: every disclosure is referenced by
 * a digest and included once, one referenced from an `_sd` array has three
 * elements (salt, claim name, claim value) and a claim name that is neither
 * `_sd` nor `...` nor already a claim at that level, one referenced from an
 * array element has two (salt, value), no digest appears more than once, and
 * `{"...": digest}` has no other keys.
 *
 * @param payload - The Issuer-signed JWT payload
 * @param disclosures - Each disclosure's digest, encoded form and value
 * @returns The problems found; empty when the disclosures are consistent
 */
export function findDisclosureDigestProblems(
  payload: unknown,
  disclosures: { digest: string; encoded: string; value: unknown }[],
): string[] {
  const found = collectReachableDigests(payload, disclosures);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const digest of [...found.objectProperties, ...found.arrayElements]) {
    if (seen.has(digest)) {
      problems.push(`digest ${digest} appears more than once`);
    }
    seen.add(digest);
  }
  if (found.malformedArrayElements > 0) {
    problems.push(
      `${found.malformedArrayElements} array element(s) have a "..." key next to other keys: an array element digest is an object with the "..." key only`,
    );
  }

  const elementsByDigest = new Map<string, unknown[]>();
  for (const { digest, encoded } of disclosures) {
    if (elementsByDigest.has(digest)) {
      problems.push(`disclosure ${digest} is included more than once`);
      continue;
    }
    const elements = decodeDisclosure(encoded);
    if (!elements) {
      problems.push(`disclosure ${digest} is not a JSON array`);
      continue;
    }
    elementsByDigest.set(digest, elements);
    problems.push(...findPlacementProblems(digest, elements, found));
  }

  // §7.1 step 3.3.2.3: "If the claim name already exists at the level of the
  // _sd key, the SD-JWT MUST be rejected."
  for (const level of found.objectLevels) {
    const names = new Set(level.plainClaims);
    for (const digest of level.digests) {
      const name = elementsByDigest.get(digest)?.[1];
      if (elementsByDigest.get(digest)?.length !== 3) continue;
      if (typeof name !== "string") continue;
      if (names.has(name)) {
        problems.push(
          `claim ${name} appears more than once at the same level (disclosure ${digest})`,
        );
      }
      names.add(name);
    }
  }
  return problems;
}

export function generateSRIHash(content: string): string {
  const digest = crypto.createHash("sha256").update(content).digest("base64");
  return `sha256-${digest}`;
}

function addClaimPath(
  frame: PresentationFrameObject,
  claimPath: DcqlClaimPath,
  pathIndex: number,
): void {
  const segment = claimPath[pathIndex];
  if (segment === undefined) return;

  const key = String(segment);
  if (pathIndex === claimPath.length - 1) {
    frame[key] = true;
    return;
  }

  if (frame[key] === true) return;

  const childFrame = isPresentationFrameObject(frame[key]) ? frame[key] : {};
  frame[key] = childFrame;
  addClaimPath(childFrame, claimPath, pathIndex + 1);
}

/**
 * The digests reachable from the payload: a disclosure's value is processed
 * when a digest already found refers to it (§7.1 step 3.3), so the digests
 * inside a disclosure nothing refers to are not references.
 */
function collectReachableDigests(
  payload: unknown,
  disclosures: { digest: string; value: unknown }[],
): EmbeddedDisclosureDigests {
  const found = collectDisclosureDigests(payload);
  const byDigest = new Map(disclosures.map((d) => [d.digest, d]));
  const processed = new Set<string>();
  let pending = [...found.objectProperties, ...found.arrayElements];
  while (pending.length > 0) {
    const next: string[] = [];
    for (const digest of pending) {
      const disclosure = byDigest.get(digest);
      if (processed.has(digest) || !disclosure) continue;
      processed.add(digest);
      const nested = collectDisclosureDigests(disclosure.value);
      found.objectProperties.push(...nested.objectProperties);
      found.arrayElements.push(...nested.arrayElements);
      found.objectLevels.push(...nested.objectLevels);
      found.malformedArrayElements += nested.malformedArrayElements;
      next.push(...nested.objectProperties, ...nested.arrayElements);
    }
    pending = next;
  }
  return found;
}

function createPresentationFrame(
  claimPaths: DcqlClaimPath[],
): PresentationFrameObject {
  const frame: PresentationFrameObject = {};

  for (const claimPath of claimPaths) {
    addClaimPath(frame, claimPath, 0);
  }

  return frame;
}

function decodeDisclosure(encoded: string): undefined | unknown[] {
  try {
    const elements: unknown = JSON.parse(
      Buffer.from(encoded, "base64url").toString(),
    );
    return Array.isArray(elements) ? elements : undefined;
  } catch {
    return undefined;
  }
}

function findPlacementProblems(
  digest: string,
  elements: unknown[],
  found: EmbeddedDisclosureDigests,
): string[] {
  const inObject = found.objectProperties.includes(digest);
  const inArray = found.arrayElements.includes(digest);
  const problems: string[] = [];
  if (!inObject && !inArray) {
    problems.push(`disclosure ${digest} is not referenced by any digest`);
  }
  if (inObject && elements.length !== 3) {
    problems.push(
      `disclosure ${digest} is referenced from an _sd array but has ${elements.length} elements, not 3 (salt, claim name, claim value)`,
    );
  }
  if (inObject && (elements[1] === "_sd" || elements[1] === "...")) {
    problems.push(
      `disclosure ${digest} discloses the reserved claim name ${String(elements[1])}`,
    );
  }
  if (inArray && elements.length !== 2) {
    problems.push(
      `disclosure ${digest} is referenced from an array element but has ${elements.length} elements, not 2 (salt, value)`,
    );
  }
  return problems;
}

function isPresentationFrameObject(
  value: PresentationFrameValue | undefined,
): value is PresentationFrameObject {
  return typeof value === "object" && value !== null;
}
