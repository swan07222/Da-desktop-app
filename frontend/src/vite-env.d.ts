// Vite's import.meta parts the site's code uses (scripts/build-renderer.js gives them their values when bundling)
interface ImportMeta {
    glob<T = unknown>(pattern: string, options?: { import?: string; eager?: boolean }): Record<string, () => Promise<T>>;
    readonly env: { readonly DEV: boolean; readonly PROD: boolean; readonly MODE: string };
}
