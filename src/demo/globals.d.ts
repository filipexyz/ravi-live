/** What the demo pages tell the tool that takes pictures of them (`tools/shots.mjs`). */
declare global {
  interface Window {
    /** Every scene the page can show, by name. */
    __scenes: string[];
    /** True once the scene asked for is on screen and settled. */
    __sceneReady: boolean;
  }
}

export {};
