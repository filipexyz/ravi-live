import { describe, expect, it } from "vitest";
import { arrangeDevices, cleanDeviceLabel, currentDeviceLabel, resolveDevice } from "../../src/renderer/lib/devices.js";

const info = (kind: MediaDeviceKind, deviceId: string, label: string) => ({ kind, deviceId, label });

describe("device names", () => {
  it("drops what the browser adds around a name", () => {
    expect(cleanDeviceLabel("Default - MacBook Pro Microphone (Built-in)")).toBe("MacBook Pro Microphone");
    expect(cleanDeviceLabel("Padrão - Microfone do MacBook Pro (Integrado)")).toBe("Microfone do MacBook Pro");
    expect(cleanDeviceLabel("USB Audio Device (0d8c:0014)")).toBe("USB Audio Device");
    expect(cleanDeviceLabel("AirPods Pro (Bluetooth)")).toBe("AirPods Pro");
    expect(cleanDeviceLabel("RC-505mk2")).toBe("RC-505mk2");
  });
});

describe("the device lists", () => {
  it("puts the system default first and drops the communications alias", () => {
    const devices = arrangeDevices([
      info("audioinput", "mic-1", "AirPods Pro (Bluetooth)"),
      info("audioinput", "communications", "Communications - AirPods Pro"),
      info("audioinput", "default", "Default - MacBook Pro Microphone (Built-in)"),
      info("audiooutput", "out-1", "RC-505mk2"),
      info("audiooutput", "default", "Default - RC-505mk2"),
      info("videoinput", "cam-1", "FaceTime HD Camera"),
    ]);
    expect(devices.mics).toEqual([
      { id: "default", label: "MacBook Pro Microphone", isDefault: true },
      { id: "mic-1", label: "AirPods Pro", isDefault: false },
    ]);
    expect(devices.outputs.map((device) => device.id)).toEqual(["default", "out-1"]);
  });

  it("keeps the nameless entries the browser gives before the microphone was allowed", () => {
    expect(arrangeDevices([info("audioinput", "", "")]).mics).toEqual([{ id: "", label: "", isDefault: false }]);
  });
});

describe("the device to use", () => {
  const devices = [
    { id: "default", label: "RC-505mk2", isDefault: true },
    { id: "out-1", label: "RC-505mk2", isDefault: false },
    { id: "out-2", label: "MacBook Pro Speakers", isDefault: false },
  ];

  it("is the saved one while it is plugged in", () => {
    expect(resolveDevice(devices, "out-2", "MacBook Pro Speakers")?.id).toBe("out-2");
  });

  it("is found by name when its id changed", () => {
    expect(resolveDevice(devices, "an-old-id", "MacBook Pro Speakers")?.id).toBe("out-2");
  });

  it("is the system's when nothing was saved, or when the saved one is gone", () => {
    expect(resolveDevice(devices, undefined, undefined)).toBeUndefined();
    expect(resolveDevice(devices, "gone", "AirPods Pro")).toBeUndefined();
    expect(resolveDevice(devices, "gone", "")).toBeUndefined();
    expect(resolveDevice([], "out-2", "MacBook Pro Speakers")).toBeUndefined();
  });

  it("is never the 'default' entry itself: that one follows the system", () => {
    expect(resolveDevice(devices, "default", "RC-505mk2")?.id).toBe("out-1");
    expect(resolveDevice([devices[0]!], "default", "RC-505mk2")).toBeUndefined();
  });

  it("is named for what is in use right now", () => {
    expect(currentDeviceLabel(devices, devices[2])).toBe("MacBook Pro Speakers");
    expect(currentDeviceLabel(devices, undefined)).toBe("RC-505mk2");
    expect(currentDeviceLabel([devices[2]!], undefined)).toBe("MacBook Pro Speakers");
    expect(currentDeviceLabel([], undefined)).toBe("");
  });
});
