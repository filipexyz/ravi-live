export interface AudioDevice {
  id: string;
  label: string;
  /** The entry that follows whatever the system uses. */
  isDefault: boolean;
}

export interface AudioDevices {
  mics: AudioDevice[];
  outputs: AudioDevice[];
}

/**
 * Chromium lists the system default as its own entry ("Default - MacBook Pro Microphone
 * (Built-in)") next to the real devices, and appends connection details to names. People know
 * their devices by the plain name.
 */
export function cleanDeviceLabel(label: string): string {
  return label
    .replace(/^(Default|Padrão|Communications|Comunicações)\s*-\s*/i, "")
    .replace(/\s*\((Built-in|Integrado|Virtual|Bluetooth|USB)\)\s*$/i, "")
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "")
    .trim();
}

export function arrangeDevices(list: Array<Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">>): AudioDevices {
  const pick = (kind: MediaDeviceKind): AudioDevice[] => {
    const devices: AudioDevice[] = [];
    for (const info of list) {
      if (info.kind !== kind || info.deviceId === "communications") continue;
      devices.push({ id: info.deviceId, label: cleanDeviceLabel(info.label), isDefault: info.deviceId === "default" });
    }
    // The default first; it carries the name of the device it currently points to.
    return devices.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  };
  return { mics: pick("audioinput"), outputs: pick("audiooutput") };
}

export async function listAudioDevices(): Promise<AudioDevices> {
  if (!navigator.mediaDevices?.enumerateDevices) return { mics: [], outputs: [] };
  try {
    return arrangeDevices(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return { mics: [], outputs: [] };
  }
}

export function watchAudioDevices(listener: () => void): () => void {
  const media = navigator.mediaDevices;
  if (!media?.addEventListener) return () => undefined;
  media.addEventListener("devicechange", listener);
  return () => media.removeEventListener("devicechange", listener);
}

/**
 * The device to use: the saved one if it is plugged in, the same device under a new id (ids can
 * change; names rarely do), otherwise the system default (`undefined`).
 */
export function resolveDevice(devices: AudioDevice[], savedId?: string, savedLabel?: string): AudioDevice | undefined {
  if (!savedId) return undefined;
  const byId = devices.find((device) => device.id === savedId && !device.isDefault);
  if (byId) return byId;
  if (savedLabel) return devices.find((device) => !device.isDefault && device.label === savedLabel);
  return undefined;
}

/** The name to show for what is in use right now. */
export function currentDeviceLabel(devices: AudioDevice[], chosen: AudioDevice | undefined): string {
  if (chosen) return chosen.label;
  return devices.find((device) => device.isDefault)?.label || devices[0]?.label || "";
}
