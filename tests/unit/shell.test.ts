import { describe, expect, it } from "vitest";
import { isInsecure, isLoopback, isRelayedPath, normalizeServerUrl } from "../../src/shared/shell.js";

describe("isRelayedPath", () => {
  it("lets the voice commands, the call stream and the version probe through", () => {
    expect(isRelayedPath("POST", "/api/v1/voice/calls/start")).toBe(true);
    expect(isRelayedPath("POST", "/api/v1/voice/calls/cancel-turn")).toBe(true);
    expect(isRelayedPath("post", "/api/v1/voice/targets/list")).toBe(true);
    expect(isRelayedPath("GET", "/api/v1/_stream/voice/vcall_01HX")).toBe(true);
    expect(isRelayedPath("GET", "/api/v1/_meta/version")).toBe(true);
  });

  it("relays nothing else of the server", () => {
    expect(isRelayedPath("POST", "/api/v1/sessions/send")).toBe(false);
    // Pairing and revoking devices, and editing profiles, are the operator's business.
    expect(isRelayedPath("POST", "/api/v1/voice/devices/pair")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice/devices/revoke")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice/profiles/update")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice/calls/send")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice/calls/start/extra")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice/../sessions/send")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/voice//calls")).toBe(false);
    expect(isRelayedPath("GET", "/api/v1/voice/calls/list")).toBe(false);
    expect(isRelayedPath("GET", "/api/v1/_stream/sessions/main")).toBe(false);
    expect(isRelayedPath("GET", "/api/v1/_stream/voice/a/b")).toBe(false);
    expect(isRelayedPath("DELETE", "/api/v1/voice/calls/end")).toBe(false);
    expect(isRelayedPath("POST", "/api/v1/_meta/version")).toBe(false);
  });
});

describe("normalizeServerUrl", () => {
  it("accepts what people type", () => {
    expect(normalizeServerUrl("http://127.0.0.1:4211")).toBe("http://127.0.0.1:4211");
    expect(normalizeServerUrl(" 127.0.0.1:4211/ ")).toBe("http://127.0.0.1:4211");
    expect(normalizeServerUrl("https://ravi.exemplo.com.br/")).toBe("https://ravi.exemplo.com.br");
    expect(normalizeServerUrl("localhost:4211")).toBe("http://localhost:4211");
    expect(normalizeServerUrl("https://casa.exemplo.com.br/ravi/")).toBe("https://casa.exemplo.com.br/ravi");
  });

  it("assumes TLS for anything that is not this machine", () => {
    // The key rides on every request: a bare name must not mean "in clear".
    expect(normalizeServerUrl("ravi.exemplo.com.br")).toBe("https://ravi.exemplo.com.br");
    expect(normalizeServerUrl("192.168.0.10:4211")).toBe("https://192.168.0.10:4211");
    expect(normalizeServerUrl("mac-mini.local:4211/ravi/")).toBe("https://mac-mini.local:4211/ravi");
    expect(normalizeServerUrl("[::1]:4211")).toBe("http://[::1]:4211");
    expect(normalizeServerUrl("LOCALHOST:4211")).toBe("http://localhost:4211");
    // Typed in full, it is what the person typed.
    expect(normalizeServerUrl("http://192.168.0.10:4211")).toBe("http://192.168.0.10:4211");
  });

  it("refuses anything that is not a plain http address", () => {
    expect(normalizeServerUrl("")).toBeNull();
    expect(normalizeServerUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeServerUrl("javascript://alert(1)")).toBeNull();
    expect(normalizeServerUrl("http://user:pass@host")).toBeNull();
    expect(normalizeServerUrl("http://")).toBeNull();
  });
});

describe("isInsecure", () => {
  it("is plain http to another machine, and nothing else", () => {
    expect(isInsecure("http://192.168.0.10:4211")).toBe(true);
    expect(isInsecure("http://ravi.exemplo.com.br")).toBe(true);
    expect(isInsecure("https://ravi.exemplo.com.br")).toBe(false);
    expect(isInsecure("http://127.0.0.1:4211")).toBe(false);
    expect(isInsecure("http://localhost:4211")).toBe(false);
    expect(isInsecure("http://[::1]:4211")).toBe(false);
    expect(isInsecure("nonsense")).toBe(false);
  });
});

describe("isLoopback", () => {
  it("knows this machine", () => {
    expect(isLoopback("http://127.0.0.1:4211")).toBe(true);
    expect(isLoopback("http://localhost:4211")).toBe(true);
    expect(isLoopback("http://[::1]:4211")).toBe(true);
    expect(isLoopback("http://192.168.0.10:4211")).toBe(false);
    expect(isLoopback("https://ravi.exemplo.com.br")).toBe(false);
    expect(isLoopback("nonsense")).toBe(false);
  });
});
