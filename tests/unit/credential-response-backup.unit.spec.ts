import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  backupFileName,
  loadNotificationCredentialResponseBackup,
  loadTransactionCredentialResponseBackup,
  saveCredentialResponseBackup,
} from "@/logic/credential-response-backup";

const dpopJwk = {
  alg: "ES256",
  crv: "P-256",
  d: "d",
  kid: "kid",
  kty: "EC" as const,
  x: "x",
  y: "y",
};

describe("credential response backup file names", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { force: true, recursive: true });
  });
  const backupDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wct-backup-"));
    dirs.push(dir);
    return dir;
  };

  it("names the file by the SHA-256 of the identifier", () => {
    expect(backupFileName("abc")).toBe(
      `${createHash("sha256").update("abc").digest("hex")}.json`,
    );
  });

  it.each([
    ["a 500-character id", "n".repeat(500)],
    ["a standard base64 id", "q+/Zc9w/AB=="],
    ["a whitespace-only id", "   "],
    ["a relative path", "../x"],
    ["a dot-dot id", ".."],
  ])(
    "saves and loads the backup of %s, with the id inside the file",
    (_, identifier) => {
      const dir = backupDir();

      const files = saveCredentialResponseBackup(dir, {
        access_token: "at",
        dpop_jwk: dpopJwk,
        notification_id: identifier,
        refresh_token: "rt",
        transaction_id: identifier,
      });

      expect(files).toEqual([
        path.join(dir, "transactions", backupFileName(identifier)),
        path.join(dir, "notifications", backupFileName(identifier)),
      ]);
      for (const file of files) {
        expect(JSON.parse(readFileSync(file, "utf8")).notification_id).toBe(
          identifier,
        );
      }
      expect(
        loadNotificationCredentialResponseBackup(dir, identifier)
          .notification_id,
      ).toBe(identifier);
      expect(
        loadTransactionCredentialResponseBackup(dir, identifier).transaction_id,
      ).toBe(identifier);
    },
  );

  it("still loads a backup an earlier version named after the identifier", () => {
    const dir = backupDir();
    mkdirSync(path.join(dir, "notifications"));
    writeFileSync(
      path.join(dir, "notifications", "legacy-id.json"),
      JSON.stringify({ dpop_jwk: dpopJwk, notification_id: "legacy-id" }),
    );

    expect(
      loadNotificationCredentialResponseBackup(dir, "legacy-id")
        .notification_id,
    ).toBe("legacy-id");
  });
});
