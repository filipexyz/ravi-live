/** Pictures a demo page imports: the bundler hands back an address (the picture itself, inlined). */
declare module "*.png" {
  const url: string;
  export default url;
}

declare module "*.webp" {
  const url: string;
  export default url;
}

interface ImportMeta {
  /** Files that may or may not be there, by pattern. */
  glob<T>(pattern: string, options: { eager: true; query?: string; import?: string }): Record<string, T>;
}
