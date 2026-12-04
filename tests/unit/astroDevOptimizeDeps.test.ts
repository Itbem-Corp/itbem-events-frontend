import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  DEV_SSR_PREBUNDLED_DEPS,
  devSsrPrebundledDeps,
} from "../../scripts/vite-dev-ssr-deps.mjs";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

type ConfigEnvironmentHook = (
  name: string,
  options: { optimizeDeps?: { noDiscovery?: boolean } },
) => { optimizeDeps?: { include?: string[] } } | undefined;

const hook = devSsrPrebundledDeps().configEnvironment as unknown as ConfigEnvironmentHook;

// EV-59: with an empty node_modules/.vite, `astro dev` discovered
// astro/app/manifest mid-request, re-optimized the workerd "ssr" deps and
// crashed with "The file does not exist ... deps_ssr/base-*.js".
// The end-to-end proof is `npm run smoke:dev-cold`; this pins the config.
describe("dev-only SSR dependency pre-bundling (EV-59)", () => {
  it("pre-bundles the entry points the workerd runner discovered late", () => {
    expect(DEV_SSR_PREBUNDLED_DEPS).toEqual(
      expect.arrayContaining(["astro/app/manifest", "astro/logger/json"]),
    );
    expect(hook("ssr", {})).toEqual({
      optimizeDeps: { include: DEV_SSR_PREBUNDLED_DEPS },
    });
  });

  it("only touches the ssr environment and leaves type generation alone", () => {
    expect(hook("client", {})).toBeUndefined();
    expect(hook("astro", {})).toBeUndefined();
    expect(hook("prerender", {})).toBeUndefined();
    // @astrojs/cloudflare sets noDiscovery for `astro sync`/`astro check`.
    expect(hook("ssr", { optimizeDeps: { noDiscovery: true } })).toBeUndefined();
  });

  it("runs in dev only and after the adapter's own environment config", () => {
    const plugin = devSsrPrebundledDeps();
    expect(plugin.apply).toBe("serve");
    expect(plugin.enforce).toBe("post");
  });

  it("is registered in astro.config.mjs", () => {
    const config = read("../../astro.config.mjs");
    expect(config).toContain(
      'import { devSsrPrebundledDeps } from "./scripts/vite-dev-ssr-deps.mjs";',
    );
    const plugins = config.slice(config.indexOf("plugins: [", config.indexOf("vite: {")));
    expect(plugins).toContain("devSsrPrebundledDeps(),");
  });

  it("names dependencies that astro still exports", () => {
    const exportsMap = JSON.parse(read("../../node_modules/astro/package.json")).exports;
    for (const dep of DEV_SSR_PREBUNDLED_DEPS) {
      expect(exportsMap, dep).toHaveProperty([`./${dep.slice("astro/".length)}`]);
    }
  });
});
