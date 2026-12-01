/**
 * The offer is sent once, with no trickle: it must already carry the ICE candidates. Waits for
 * gathering to finish, or for `timeoutMs`, and returns the SDP to send.
 */
export async function gatheredOffer(peer: RTCPeerConnection, timeoutMs = 2500): Promise<string> {
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  if (peer.iceGatheringState !== "complete") {
    await new Promise<void>((resolve) => {
      const done = () => {
        peer.removeEventListener("icegatheringstatechange", check);
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (peer.iceGatheringState === "complete") done();
      };
      const timer = setTimeout(done, timeoutMs);
      peer.addEventListener("icegatheringstatechange", check);
    });
  }
  const sdp = peer.localDescription?.sdp ?? offer.sdp;
  if (!sdp) throw new Error("The browser produced no SDP offer");
  return sdp;
}

/** Resolves when the peer reports `connected`; rejects on `failed`, `closed` or after `timeoutMs`. */
export function peerConnected(peer: RTCPeerConnection, timeoutMs = 15000): Promise<void> {
  if (peer.connectionState === "connected") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      peer.removeEventListener("connectionstatechange", check);
      clearTimeout(timer);
    };
    const check = () => {
      if (peer.connectionState === "connected") {
        cleanup();
        resolve();
      } else if (peer.connectionState === "failed" || peer.connectionState === "closed") {
        cleanup();
        reject(new Error(`media ${peer.connectionState}`));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("media timeout"));
    }, timeoutMs);
    peer.addEventListener("connectionstatechange", check);
  });
}
