// EV-59: `astro dev` crashed on its first start with an empty node_modules/.vite.
//
// @astrojs/cloudflare pre-bundles a fixed list of astro entry points for the
// workerd "ssr" environment, but not `astro/app/manifest`. Vite discovers it
// mid-request, re-optimizes, and the new run rewrites the shared chunks
// (deps_ssr/base-*.js) that the workerd runner already imported: the runner
// fails with "The file does not exist ... in the optimize deps directory" and
// the dev server exits. Declaring the dependency up front makes the first
// optimization complete, so there is no re-optimization on a cold start.
//
// Dev only (`apply: "serve"`): the dependency optimizer does not run in
// `astro build`, so production output is unchanged.

/**
 * Dependencies the workerd "ssr" environment loads but the adapter does not
 * pre-bundle. `astro/logger/json` is loaded when astro runs with JSON logs
 * (`--json`, or automatically when it detects an AI agent, as in Torre's stack);
 * it triggered the same late re-optimization.
 */
export const DEV_SSR_PREBUNDLED_DEPS = ["astro/app/manifest", "astro/logger/json"];

/** @returns {import('vite').Plugin} */
export function devSsrPrebundledDeps() {
  return {
    name: "eventiapp:dev-ssr-prebundled-deps",
    apply: "serve",
    // After @astrojs/cloudflare's own configEnvironment hook, so its
    // type-generation setup (noDiscovery, empty include) is visible here.
    enforce: "post",
    configEnvironment(name, options) {
      if (name !== "ssr" || options.optimizeDeps?.noDiscovery) return;
      return { optimizeDeps: { include: [...DEV_SSR_PREBUNDLED_DEPS] } };
    },
  };
}
