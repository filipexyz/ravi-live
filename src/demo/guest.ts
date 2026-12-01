/**
 * The app as the guest of a page. Each of its windows was written to be alone in a window of its
 * own: it listens for keys on the whole document, takes the keyboard when it opens, and brings
 * what it wants read into view. Inside a page that scrolls, those manners have to stop at the
 * stage: the rest of the page, its keyboard and its scroll belong to the person reading it.
 *
 * `stage` is the drawn desktop, `panel` the panel's place on it. Nothing here changes what the
 * app does once the person is in it.
 */
export function keepToStage(stage: string, panel: string): { invite(): void } {
  const inStage = (node: unknown): node is Element => node instanceof Element && node.closest(stage) !== null;
  const inPanel = (node: unknown): boolean => node instanceof Element && node.closest(panel) !== null;

  // Only the panel listens for keys on the document, and only a key pressed in the panel reaches
  // it. Outside the stage the arrows scroll the page and Return does what the focused button does;
  // the settings window is, in the app, another window, with a keyboard the panel never hears.
  document.body.addEventListener("keydown", (event) => {
    if (!inPanel(event.target)) event.stopPropagation();
  });

  // The app may move the keyboard only where the person already is: with the keyboard in the
  // stage, or just after a key or a tap in it. Otherwise a scene chosen from the list would pull
  // the keyboard (and the page, scrolled to the field) away from the list.
  let touched = Number.NEGATIVE_INFINITY;
  const touch = (event: Event) => {
    if (inStage(event.target)) touched = performance.now();
  };
  document.addEventListener("keydown", touch, true);
  document.addEventListener("pointerdown", touch, true);
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    const invited = inStage(document.activeElement) || performance.now() - touched < 2000;
    if (inStage(this) && !invited) return;
    focus.call(this, options);
  };

  // "Into view" means into view inside the window that asked. The page is not scrolled for it.
  const intoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    const desk = this.closest(stage);
    if (!desk) {
      intoView.call(this, how);
      return;
    }
    for (let box = this.parentElement; box && box !== desk; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      const outer = box.getBoundingClientRect();
      const inner = this.getBoundingClientRect();
      // The stage may be drawn smaller than it is laid out: scroll in the window's own measure.
      const scale = outer.height / box.offsetHeight || 1;
      if (inner.top < outer.top) box.scrollTop -= (outer.top - inner.top) / scale;
      else if (inner.bottom > outer.bottom) box.scrollTop += (inner.bottom - outer.bottom) / scale;
    }
  };

  // The page itself hands the keyboard to the app, where it puts back a window the person was in.
  return {
    invite() {
      touched = performance.now();
    },
  };
}
