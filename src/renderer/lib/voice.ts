import { createRaviVoice } from "@ravi-os/voice";
import type { VoiceApi } from "../../core/live-call.js";

export interface SessionTarget {
  name: string;
  agentId: string | null;
  activeCalls: number;
}

export interface Voice {
  api: VoiceApi;
  /** Sessions this device may call. */
  sessions(): Promise<{ items: SessionTarget[]; total: number }>;
}

/**
 * The kit, pointed at the app's own origin. The shell relays `/api/v1/...` to the person's Ravi
 * server and adds the device key there, so no key exists in this window: the bearer below is a
 * placeholder the shell replaces.
 */
export function createVoice(): Voice {
  const voice = createRaviVoice({ baseUrl: window.location.origin, contextKey: "relay" });
  const api: VoiceApi = {
    start: (session, options) => voice.start(session, options),
    // All of them (the server's largest page), not the first fifty: the call's own profile may be past it.
    profiles: () => voice.client.voice.profiles.list({ limit: "500" }),
    client: voice.client,
  };
  return {
    api,
    async sessions() {
      const listed = await voice.client.voice.targets.list({ limit: "200" });
      return {
        items: listed.targets.map((target) => ({
          name: target.sessionName,
          agentId: target.agentId,
          activeCalls: target.activeCalls,
        })),
        total: listed.total,
      };
    },
  };
}
