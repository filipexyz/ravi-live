import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type ElectronApplication, _electron as electron, type Page } from "@playwright/test";
import { FakeGateway } from "./fake-gateway.js";

const FAKE_MEDIA = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];

/**
 * The far end of the audio: a browser tab that answers the app's offer the way the live voice
 * does, so the app's whole media path (offer, candidates, answer, connection, remote track) runs
 * for real. Its fake microphone beeps, which is "Ravi speaking".
 */
export class VoicePeer {
  private constructor(
    private readonly browser: Browser,
    readonly page: Page,
  ) {}

  static async open(origin: string): Promise<VoicePeer> {
    const browser = await chromium.launch({ args: [...FAKE_MEDIA, "--autoplay-policy=no-user-gesture-required"] });
    const context = await browser.newContext();
    await context.grantPermissions(["microphone"], { origin });
    const page = await context.newPage();
    await page.goto(`${origin}/provider.html`);
    await page.evaluate(() => {
      const state = { peers: [] as RTCPeerConnection[], offers: [] as string[], heard: [] as MediaStreamTrack[] };
      Object.assign(window, { voice: state });
    });
    return new VoicePeer(browser, page);
  }

  async answer(offer: string): Promise<string> {
    return this.page.evaluate(async (sdp) => {
      const state = (
        window as unknown as { voice: { peers: RTCPeerConnection[]; offers: string[]; heard: MediaStreamTrack[] } }
      ).voice;
      state.offers.push(sdp);
      const peer = new RTCPeerConnection();
      state.peers.push(peer);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
      peer.addEventListener("track", (event) => state.heard.push(event.track));
      await peer.setRemoteDescription({ type: "offer", sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== "complete") {
        await new Promise<void>((resolve) => {
          const check = () => peer.iceGatheringState === "complete" && resolve();
          peer.addEventListener("icegatheringstatechange", check);
          setTimeout(resolve, 3000);
        });
      }
      return peer.localDescription?.sdp ?? "";
    }, offer);
  }

  /** The far end disappears without a word, like a dropped network. */
  async drop(): Promise<void> {
    await this.page.evaluate(() => {
      const state = (window as unknown as { voice: { peers: RTCPeerConnection[] } }).voice;
      state.peers.at(-1)?.close();
    });
  }

  connectionStates(): Promise<string[]> {
    return this.page.evaluate(() =>
      (window as unknown as { voice: { peers: RTCPeerConnection[] } }).voice.peers.map((peer) => peer.connectionState),
    );
  }

  offers(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { voice: { offers: string[] } }).voice.offers);
  }

  /** How loud the app's microphone arrives here, 0 to 1, peak over about a second and a half. */
  async hears(): Promise<number> {
    return this.page.evaluate(async () => {
      const state = (window as unknown as { voice: { heard: MediaStreamTrack[] } }).voice;
      const track = state.heard.at(-1);
      if (!track) return 0;
      const context = new AudioContext();
      await context.resume();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
      // Chromium only pulls a remote track into WebAudio while an element plays it.
      const audio = new Audio();
      audio.srcObject = new MediaStream([track]);
      audio.muted = true;
      await audio.play().catch(() => undefined);
      const frame = new Float32Array(analyser.fftSize);
      let peak = 0;
      const until = performance.now() + 1600;
      while (performance.now() < until) {
        analyser.getFloatTimeDomainData(frame);
        for (const sample of frame) peak = Math.max(peak, Math.abs(sample));
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await context.close();
      return peak;
    });
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}

export interface Rig {
  gateway: FakeGateway;
  peer: VoicePeer;
  app: ElectronApplication;
  userData: string;
  panel(): Promise<Page>;
  settings(): Promise<Page>;
  close(): Promise<void>;
}

export async function launch(options: { userData?: string } = {}): Promise<Rig> {
  const gateway = new FakeGateway();
  const origin = await gateway.listen();
  const peer = await VoicePeer.open(origin);
  gateway.answer = (offer) => peer.answer(offer);
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), "ravi-voice-e2e-"));
  const app = await electron.launch({
    args: [".", "--no-sandbox", "--password-store=basic", ...FAKE_MEDIA],
    env: {
      ...process.env,
      RAVI_VOICE_USER_DATA: userData,
      RAVI_VOICE_SHOW_PANEL: "1",
      RAVI_VOICE_TEST_KEYSTORE: "1",
    } as Record<string, string>,
  });
  const find = async (name: string): Promise<Page> => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const page = app.windows().find((window) => window.url().includes(`/${name}.html`));
      if (page) {
        await page.waitForLoadState("domcontentloaded");
        return page;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the ${name} window did not open`);
  };
  return {
    gateway,
    peer,
    app,
    userData,
    panel: () => find("panel"),
    settings: () => find("settings"),
    async close() {
      await app.close().catch(() => undefined);
      await peer.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
    },
  };
}

/** Pairs the app with the stand-in gateway through its own pairing window. */
export async function pair(rig: Rig, key = rig.gateway.key): Promise<Page> {
  const settings = await rig.settings();
  await settings.locator('input[name="address"]').fill(rig.gateway.url);
  await settings.locator('input[name="key"]').fill(key);
  await settings.locator('[data-action="pair"]').click();
  return settings;
}
