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
  v: 2;
  /** The server this key belongs to, in clear so the app can say "paired" without the Keychain. */
  serverUrl: string;
  savedAt: number;
  hint: string;
  /** The address and the key, encrypted together: what is sent where is not editable on disk. */
  cipher: string;
}

/**
 * The device key. Encrypted by the system before it touches the disk, read back only by the main
 * process, and bound to the address it was paired with: the address is sealed with the key, so
 * neither changing the setting nor editing this file carries the key to another server.
 */
export class KeyStore {
  private readonly file: string;
  private cache: { serverUrl: string; key: string } | null = null;
  private unreadable = false;

  constructor(
    private readonly dir: string,
    private readonly cipher: Cipher,
  ) {
    this.file = join(dir, "device-key.json");
  }

  async save(serverUrl: string, key: string, now = Date.now()): Promise<void> {
    if (!(await this.cipher.available())) throw new Error("ENCRYPTION_UNAVAILABLE");
    const stored: Stored = {
      v: 2,
      serverUrl,
      savedAt: now,
      hint: key.slice(-4),
      cipher: (await this.cipher.encrypt(JSON.stringify({ serverUrl, key }))).toString("base64"),
    };
    mkdirSync(this.dir, { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(stored), { mode: 0o600 });
    renameSync(temp, this.file);
    this.cache = { serverUrl, key };
    this.unreadable = false;
  }

  /** Reads the stored key once, so `pairing` can tell a key that is there from one that works. */
  async load(): Promise<void> {
    const stored = this.read();
    if (stored) await this.keyFor(stored.serverUrl);
  }

  /** The key for this server, or null when none is stored for it. */
  async keyFor(serverUrl: string): Promise<string | null> {
    if (this.cache) return this.cache.serverUrl === serverUrl ? this.cache.key : null;
    // Asked once per run: a refused Keychain prompt is not asked again on every request.
    if (this.unreadable) return null;
    const stored = this.read();
    if (!stored) return null;
    try {
      const sealed = JSON.parse(await this.cipher.decrypt(Buffer.from(stored.cipher, "base64"))) as {
        serverUrl?: unknown;
        key?: unknown;
      };
      if (typeof sealed.key !== "string" || !sealed.key || sealed.serverUrl !== stored.serverUrl) {
        throw new Error("BINDING_MISMATCH");
      }
      this.cache = { serverUrl: stored.serverUrl, key: sealed.key };
      return stored.serverUrl === serverUrl ? sealed.key : null;
    } catch {
      // Encrypted by another user or machine, refused by the Keychain, or edited: useless here.
      this.unreadable = true;
      return null;
    }
  }

  pairing(serverUrl: string): Pairing {
    const stored = this.read();
    if (!stored || stored.serverUrl !== serverUrl) return { paired: false };
    if (this.unreadable) return { paired: false, unreadable: true };
    return { paired: true, savedAt: stored.savedAt, hint: stored.hint };
  }

  clear(): void {
    this.cache = null;
    this.unreadable = false;
    rmSync(this.file, { force: true });
  }

  private read(): Stored | null {
    try {
      const stored = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Stored>;
      if (stored.v !== 2 || typeof stored.cipher !== "string" || typeof stored.serverUrl !== "string") return null;
      return {
        v: 2,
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
