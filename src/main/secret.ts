import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pairing } from "../shared/shell.js";

/** The system's encryption (the Keychain on a Mac), as much of it as this file needs. */
export interface Cipher {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

interface Stored {
  v: 1;
  /** The server this key belongs to. It is sent nowhere else. */
  serverUrl: string;
  savedAt: number;
  hint: string;
  cipher: string;
}

/**
 * The device key. Encrypted by the system before it touches the disk, read back only by the main
 * process, and bound to the address it was paired with: changing the address does not carry the
 * key to another server.
 */
export class KeyStore {
  private readonly file: string;
  private cache: { serverUrl: string; key: string } | null = null;

  constructor(
    private readonly dir: string,
    private readonly cipher: Cipher,
  ) {
    this.file = join(dir, "device-key.json");
  }

  async save(serverUrl: string, key: string, now = Date.now()): Promise<void> {
    if (!(await this.cipher.available())) throw new Error("ENCRYPTION_UNAVAILABLE");
    const stored: Stored = {
      v: 1,
      serverUrl,
      savedAt: now,
      hint: key.slice(-4),
      cipher: (await this.cipher.encrypt(key)).toString("base64"),
    };
    mkdirSync(this.dir, { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(stored), { mode: 0o600 });
    renameSync(temp, this.file);
    this.cache = { serverUrl, key };
  }

  /** The key for this server, or null when none is stored for it. */
  async keyFor(serverUrl: string): Promise<string | null> {
    if (this.cache) return this.cache.serverUrl === serverUrl ? this.cache.key : null;
    const stored = this.read();
    if (!stored) return null;
    try {
      const key = await this.cipher.decrypt(Buffer.from(stored.cipher, "base64"));
      this.cache = { serverUrl: stored.serverUrl, key };
      return stored.serverUrl === serverUrl ? key : null;
    } catch {
      // Encrypted by another user or machine: useless here.
      return null;
    }
  }

  pairing(serverUrl: string): Pairing {
    const stored = this.read();
    if (!stored || stored.serverUrl !== serverUrl) return { paired: false };
    return { paired: true, savedAt: stored.savedAt, hint: stored.hint };
  }

  clear(): void {
    this.cache = null;
    rmSync(this.file, { force: true });
  }

  private read(): Stored | null {
    try {
      const stored = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Stored>;
      if (stored.v !== 1 || typeof stored.cipher !== "string" || typeof stored.serverUrl !== "string") return null;
      return {
        v: 1,
        serverUrl: stored.serverUrl,
        savedAt: Number(stored.savedAt) || 0,
        hint: typeof stored.hint === "string" ? stored.hint.slice(-4) : "",
        cipher: stored.cipher,
      };
    } catch {
      return null;
    }
  }
}
