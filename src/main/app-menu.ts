import type { MenuItemConstructorOptions } from "electron";
import type { Language } from "../shared/shell.js";

export interface AppMenuOptions {
  name: string;
  language: Language;
  /** A build someone runs, as opposed to a developer's. */
  packaged: boolean;
  onSettings(): void;
  onQuit(): void;
}

const WORDS = {
  "pt-BR": {
    about: (name: string) => `Sobre o ${name}`,
    settings: "Ajustes…",
    hide: (name: string) => `Ocultar ${name}`,
    hideOthers: "Ocultar Outros",
    showAll: "Mostrar Tudo",
    quit: (name: string) => `Encerrar ${name}`,
    edit: "Editar",
    undo: "Desfazer",
    redo: "Refazer",
    cut: "Cortar",
    copy: "Copiar",
    paste: "Colar",
    selectAll: "Selecionar Tudo",
    window: "Janela",
    minimize: "Minimizar",
    close: "Fechar",
    develop: "Desenvolver",
    devTools: "Ferramentas de desenvolvimento",
  },
  en: {
    about: (name: string) => `About ${name}`,
    settings: "Settings…",
    hide: (name: string) => `Hide ${name}`,
    hideOthers: "Hide Others",
    showAll: "Show All",
    quit: (name: string) => `Quit ${name}`,
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    window: "Window",
    minimize: "Minimize",
    close: "Close",
    develop: "Develop",
    devTools: "Developer Tools",
  },
} as const;

/**
 * The application menu, in place of the one Electron gives an app that sets none. That default
 * carries Reload (it would drop a call) and Developer Tools; this one has what the settings window
 * needs to type and paste a key, and a Quit that hangs up first.
 */
export function appMenuTemplate(options: AppMenuOptions): MenuItemConstructorOptions[] {
  const words = WORDS[options.language];
  const template: MenuItemConstructorOptions[] = [
    {
      label: options.name,
      submenu: [
        { role: "about", label: words.about(options.name) },
        { type: "separator" },
        { label: words.settings, accelerator: "Command+,", click: () => options.onSettings() },
        { type: "separator" },
        { role: "hide", label: words.hide(options.name) },
        { role: "hideOthers", label: words.hideOthers },
        { role: "unhide", label: words.showAll },
        { type: "separator" },
        // Not the `quit` role: this one ends the call on the server before the app goes.
        { label: words.quit(options.name), accelerator: "Command+Q", click: () => options.onQuit() },
      ],
    },
    {
      label: words.edit,
      submenu: [
        { role: "undo", label: words.undo },
        { role: "redo", label: words.redo },
        { type: "separator" },
        { role: "cut", label: words.cut },
        { role: "copy", label: words.copy },
        { role: "paste", label: words.paste },
        { role: "selectAll", label: words.selectAll },
      ],
    },
    {
      label: words.window,
      submenu: [
        { role: "minimize", label: words.minimize },
        { role: "close", label: words.close },
      ],
    },
  ];
  if (!options.packaged) {
    template.push({ label: words.develop, submenu: [{ role: "toggleDevTools", label: words.devTools }] });
  }
  return template;
}
