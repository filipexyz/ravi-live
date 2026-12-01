import { contextBridge, ipcRenderer } from "electron";
import { type CallBadge, IPC, type Shell, type ShellCommand, type ShellState } from "../shared/shell.js";

/**
 * The only bridge between a window and the machine. Each method is one named request to the main
 * process; nothing of Electron or Node is handed to the page.
 */
const shell: Shell = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  onState(listener) {
    const handler = (_event: unknown, state: ShellState) => listener(state);
    ipcRenderer.on(IPC.state, handler);
    return () => ipcRenderer.removeListener(IPC.state, handler);
  },
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  pair: (input) => ipcRenderer.invoke(IPC.pair, input),
  check: (input) => ipcRenderer.invoke(IPC.check, input),
  findServer: () => ipcRenderer.invoke(IPC.findServer),
  forgetKey: () => ipcRenderer.invoke(IPC.forgetKey),
  askMicrophone: () => ipcRenderer.invoke(IPC.askMicrophone),
  openMicrophoneSettings: () => ipcRenderer.invoke(IPC.openMicrophoneSettings),
  openSettings: (tab) => ipcRenderer.invoke(IPC.openSettings, tab),
  showPanel: () => ipcRenderer.invoke(IPC.showPanel),
  hidePanel: () => ipcRenderer.invoke(IPC.hidePanel),
  resizePanel: (size) => ipcRenderer.invoke(IPC.resizePanel, size),
  reportCall: (badge: CallBadge) => ipcRenderer.send(IPC.reportCall, badge),
  onCommand(listener) {
    const handler = (_event: unknown, command: ShellCommand) => listener(command);
    ipcRenderer.on(IPC.command, handler);
    return () => ipcRenderer.removeListener(IPC.command, handler);
  },
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  quit: () => ipcRenderer.invoke(IPC.quit),
};

contextBridge.exposeInMainWorld("raviShell", shell);
