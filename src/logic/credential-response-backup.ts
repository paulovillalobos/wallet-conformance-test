import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { KeyPair, KeyPairJwk } from "@/types";

import { ensureDir } from "./utils";

export interface CredentialResponseBackup {
  access_token: string;
  dpop_jwk: KeyPairJwk;
  notification_id?: string;
  refresh_token?: string;
  transaction_id?: string;
}

export type CredentialResponseBackupIdentifierType =
  | "notification_id"
  | "transaction_id";

export type CredentialResponseBackupOperation =
  | "ensure_directory"
  | "parse_file"
  | "read_file"
  | "validate_content"
  | "validate_identifier"
  | "write_file";

export class CredentialResponseBackupPersistenceError extends Error {
  readonly identifierType: CredentialResponseBackupIdentifierType;
  readonly operation: CredentialResponseBackupOperation;
  readonly safePath: string;

  constructor({
    cause,
    identifierType,
    operation,
    safePath,
  }: {
    cause?: unknown;
    identifierType: CredentialResponseBackupIdentifierType;
    operation: CredentialResponseBackupOperation;
    safePath: string;
  }) {
    const causeMessage =
      cause instanceof Error
        ? cause.message
        : cause
          ? String(cause)
          : undefined;
    super(
      `Credential response backup failed during ${operation} for ${identifierType} at '${safePath}'` +
        (causeMessage ? `: ${causeMessage}` : ""),
    );
    this.name = "CredentialResponseBackupPersistenceError";
    this.identifierType = identifierType;
    this.operation = operation;
    this.safePath = safePath;
  }
}

export function saveCredentialResponseBackup(
  backupStoragePath: string,
  backup: CredentialResponseBackup,
): string[] {
  const targets: {
    identifier: string | undefined;
    identifierType: CredentialResponseBackupIdentifierType;
    subdirectory: string;
  }[] = [
    {
      identifier: backup.transaction_id,
      identifierType: "transaction_id",
      subdirectory: "transactions",
    },
    {
      identifier: backup.notification_id,
      identifierType: "notification_id",
      subdirectory: "notifications",
    },
  ];

  const selectedTargets = targets.filter(
    (target): target is (typeof targets)[number] & { identifier: string } =>
      target.identifier !== undefined,
  );
  if (selectedTargets.length === 0) return [];

  const payload = `${JSON.stringify(backup, null, 2)}\n`;

  return selectedTargets.map((target) => {
    const directory = path.join(backupStoragePath, target.subdirectory);
    ensureBackupDirectory(directory, target.identifierType);
    const filePath = backupPath(directory, target.identifier);
    writeBackupFile(filePath, payload, target.identifierType);
    return filePath;
  });
}

const privateDpopJwkSchema = z
  .object({
    alg: z.literal("ES256"),
    crv: z.literal("P-256"),
    d: z.string().min(1),
    kid: z.string().min(1),
    kty: z.literal("EC"),
    x: z.string().min(1),
    y: z.string().min(1),
  })
  .loose();

const loadableBackupSchema = z
  .object({
    access_token: z.string().optional(),
    dpop_jwk: privateDpopJwkSchema,
    notification_id: z.string().optional(),
    refresh_token: z.string().min(1).optional(),
    transaction_id: z.string().optional(),
  })
  .loose();

export type DeferredTransactionBackup = z.infer<typeof loadableBackupSchema> & {
  dPoPKey: KeyPair;
};

export type ReissuanceNotificationBackup = z.infer<
  typeof loadableBackupSchema
> & {
  dPoPKey: KeyPair;
};

/**
 * File name of a backup: the SHA-256 of the identifier, in hex.
 * notification_id and transaction_id are any String (IT-Wallet 1.4.7
 * credential-issuance-endpoint.rst), of any length and with any character,
 * so the name is never taken from the identifier itself. The backup keeps
 * the identifier, and loading checks it.
 */
export function backupFileName(identifier: string): string {
  return `${createHash("sha256").update(identifier, "utf8").digest("hex")}.json`;
}

export function loadNotificationCredentialResponseBackup(
  backupStoragePath: string,
  notificationId: string,
): ReissuanceNotificationBackup {
  return loadCredentialResponseBackup({
    backupStoragePath,
    expectedIdentifierField: "notification_id",
    identifier: notificationId,
    identifierType: "notification_id",
    subdirectory: "notifications",
  });
}

export function loadTransactionCredentialResponseBackup(
  backupStoragePath: string,
  transactionId: string,
): DeferredTransactionBackup {
  return loadCredentialResponseBackup({
    backupStoragePath,
    expectedIdentifierField: "transaction_id",
    identifier: transactionId,
    identifierType: "transaction_id",
    subdirectory: "transactions",
  });
}

function backupPath(directory: string, identifier: string): string {
  return path.join(path.resolve(directory), backupFileName(identifier));
}

function ensureBackupDirectory(
  directory: string,
  identifierType: CredentialResponseBackupIdentifierType,
): void {
  try {
    ensureDir(directory);
  } catch (cause) {
    throw new CredentialResponseBackupPersistenceError({
      cause,
      identifierType,
      operation: "ensure_directory",
      safePath: path.resolve(directory),
    });
  }
}

/**
 * The backup of `identifier`. Versions that named the file after the
 * identifier itself wrote <identifier>.json; such a backup still loads.
 */
function existingBackupPath(directory: string, identifier: string): string {
  const hashed = backupPath(directory, identifier);
  const isPlainName =
    identifier.trim().length > 0 &&
    identifier !== "." &&
    identifier !== ".." &&
    !/[/\\]/.test(identifier);
  if (existsSync(hashed) || !isPlainName) return hashed;
  const legacy = path.join(path.resolve(directory), `${identifier}.json`);
  return existsSync(legacy) ? legacy : hashed;
}

function loadCredentialResponseBackup({
  backupStoragePath,
  expectedIdentifierField,
  identifier,
  identifierType,
  subdirectory,
}: {
  backupStoragePath: string;
  expectedIdentifierField: CredentialResponseBackupIdentifierType;
  identifier: string;
  identifierType: CredentialResponseBackupIdentifierType;
  subdirectory: string;
}): z.infer<typeof loadableBackupSchema> & { dPoPKey: KeyPair } {
  const directory = path.join(backupStoragePath, subdirectory);
  const filePath = existingBackupPath(directory, identifier);
  let payload: string;
  try {
    payload = readFileSync(filePath, "utf8");
  } catch (cause) {
    throw new CredentialResponseBackupPersistenceError({
      cause,
      identifierType,
      operation: "read_file",
      safePath: filePath,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (cause) {
    throw new CredentialResponseBackupPersistenceError({
      cause,
      identifierType,
      operation: "parse_file",
      safePath: filePath,
    });
  }

  const validation = loadableBackupSchema.safeParse(parsed);
  if (!validation.success) {
    throw new CredentialResponseBackupPersistenceError({
      cause: new Error(`${identifierType} backup content is invalid`),
      identifierType,
      operation: "validate_content",
      safePath: filePath,
    });
  }

  const payloadIdentifier = validation.data[expectedIdentifierField];
  if (payloadIdentifier !== undefined && payloadIdentifier !== identifier) {
    throw new CredentialResponseBackupPersistenceError({
      cause: new Error(
        `${expectedIdentifierField} does not match requested identifier`,
      ),
      identifierType,
      operation: "validate_content",
      safePath: filePath,
    });
  }

  const privateKey = validation.data.dpop_jwk;
  const publicKey = {
    alg: privateKey.alg,
    crv: privateKey.crv,
    kid: privateKey.kid,
    kty: privateKey.kty,
    x: privateKey.x,
    y: privateKey.y,
  } as KeyPairJwk;

  return {
    ...validation.data,
    dPoPKey: {
      privateKey: privateKey as KeyPairJwk,
      publicKey,
    },
  };
}

function writeBackupFile(
  filePath: string,
  payload: string,
  identifierType: CredentialResponseBackupIdentifierType,
): void {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );

  try {
    writeFileSync(tempPath, payload, { mode: 0o600 });
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (cause) {
    if (existsSync(tempPath)) {
      rmSync(tempPath, { force: true });
    }
    throw new CredentialResponseBackupPersistenceError({
      cause,
      identifierType,
      operation: "write_file",
      safePath: filePath,
    });
  }
}
