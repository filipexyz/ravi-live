import { join } from "node:path";
import { Menu, type MenuItemConstructorOptions, type NativeImage, nativeImage, Tray } from "electron";
import type { CallBadge, Language } from "../shared/shell.js";

type Glyph = "idle" | "call" | "muted" | "attention";

export interface MenuBarOptions {
  resourcesDir: string;
  language(): Language;
  hotkey(): string;
  onToggle(): void;
  onMute(): void;
  onHangUp(): void;
  onSettings(): void;
  onQuit(): void;
}

const WORDS = {
  "pt-BR": {
    open: "Mostrar painel",
    mute: "Silenciar microfone",
    unmute: "Reativar microfone",
    hangUp: "Encerrar chamada",
    settings: "Ajustes…",
    quit: "Sair do Ravi Voz",
    idle: "Ravi Voz",
    inCall: (session: string) => `Em chamada com ${session}`,
    connecting: (session: string) => `Conectando a ${session}…`,
    reconnecting: "Reconectando…",
    approvals: (count: number) =>
      count === 1 ? "1 pedido de permissão esperando" : `${count} pedidos de permissão esperando`,
    working: "A sessão está trabalhando",
    muted: "Microfone silenciado",
  },
  en: {
    open: "Show panel",
    mute: "Mute microphone",
    unmute: "Unmute microphone",
    hangUp: "End call",
    settings: "Settings…",
    quit: "Quit Ravi Voz",
    idle: "Ravi Voz",
    inCall: (session: string) => `On a call with ${session}`,
    connecting: (session: string) => `Connecting to ${session}…`,
    reconnecting: "Reconnecting…",
    approvals: (count: number) =>
      count === 1 ? "1 permission request waiting" : `${count} permission requests waiting`,
    working: "The session is working",
    muted: "Microphone muted",
  },
} as const;

/**
 * The menu-bar item. A click shows or hides the panel; a right click opens the menu. During a call
 * it carries the call's clock, and its glyph says muted or "something is waiting for you".
 */
export class MenuBar {
  private readonly tray: Tray;
  private readonly icons: Record<Glyph, NativeImage>;
  private badge: CallBadge = { phase: "idle", session: "", muted: false, approvals: 0, working: false };
  private clock: ReturnType<typeof setInterval> | null = null;
  private glyph: Glyph = "idle";

  constructor(private readonly options: MenuBarOptions) {
    this.icons = {
      idle: this.icon("idle"),
      call: this.icon("call"),
      muted: this.icon("muted"),
      attention: this.icon("attention"),
    };
    this.tray = new Tray(this.icons.idle);
    this.tray.setIgnoreDoubleClickEvents(true);
    this.tray.on("click", () => this.options.onToggle());
    this.tray.on("right-click", () => this.tray.popUpContextMenu(this.menu()));
    this.render();
  }

  update(badge: CallBadge): void {
    this.badge = badge;
    const live = badge.phase === "live" || badge.phase === "reconnecting";
    if (live && !this.clock) this.clock = setInterval(() => this.renderTitle(), 1000);
    if (!live && this.clock) {
      clearInterval(this.clock);
      this.clock = null;
    }
    this.render();
  }

  destroy(): void {
    if (this.clock) clearInterval(this.clock);
    this.tray.destroy();
  }

  private render(): void {
    const badge = this.badge;
    const inCall = badge.phase === "starting" || badge.phase === "live" || badge.phase === "reconnecting";
    const glyph: Glyph = !inCall ? "idle" : badge.approvals > 0 ? "attention" : badge.muted ? "muted" : "call";
    if (glyph !== this.glyph) {
      this.glyph = glyph;
      this.tray.setImage(this.icons[glyph]);
    }
    this.renderTitle();
    this.tray.setToolTip(this.summary());
  }

  private renderTitle(): void {
    const badge = this.badge;
    const live = badge.phase === "live" || badge.phase === "reconnecting";
    if (process.platform !== "darwin") return;
    if (!live || !badge.startedAt) {
      this.tray.setTitle("");
      return;
    }
    const seconds = Math.max(0, Math.floor((Date.now() - badge.startedAt) / 1000));
    const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    this.tray.setTitle(text, { fontType: "monospacedDigit" });
  }

  private summary(): string {
    const words = WORDS[this.options.language()];
    const badge = this.badge;
    if (badge.phase === "starting") return words.connecting(badge.session);
    if (badge.phase === "reconnecting") return words.reconnecting;
    if (badge.phase !== "live") return words.idle;
    const parts: string[] = [words.inCall(badge.session)];
    if (badge.approvals > 0) parts.push(words.approvals(badge.approvals));
    else if (badge.working) parts.push(words.working);
    if (badge.muted) parts.push(words.muted);
    return parts.join(" · ");
  }

  private menu(): Menu {
    const words = WORDS[this.options.language()];
    const badge = this.badge;
    const inCall = badge.phase === "starting" || badge.phase === "live" || badge.phase === "reconnecting";
    const items: MenuItemConstructorOptions[] = [
      { label: this.summary(), enabled: false },
      { type: "separator" },
      { label: words.open, accelerator: this.options.hotkey() || undefined, click: () => this.options.onToggle() },
    ];
    if (inCall) {
      items.push(
        { label: badge.muted ? words.unmute : words.mute, click: () => this.options.onMute() },
        { label: words.hangUp, click: () => this.options.onHangUp() },
      );
    }
    items.push(
      { type: "separator" },
      { label: words.settings, click: () => this.options.onSettings() },
      { type: "separator" },
      { label: words.quit, click: () => this.options.onQuit() },
    );
    return Menu.buildFromTemplate(items);
  }

  private icon(glyph: Glyph): NativeImage {
    // `...Template.png` (with its `@2x`) is tinted by macOS for a light or dark menu bar.
    const image = nativeImage.createFromPath(join(this.options.resourcesDir, "tray", `${glyph}Template.png`));
    if (process.platform === "darwin") image.setTemplateImage(true);
    return image;
  }
}
