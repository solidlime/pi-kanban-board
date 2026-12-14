// Node runs .ts files by stripping types, but it does NOT rewrite `./x.js` → `./x.ts`,
// and NodeNext/tsc requires the .js spelling in source. This hook bridges the two so
// `node --test` can import src/**/*.ts directly without a build step.
// Import once, first, in any test that touches src/*.ts.
//
// A test home is thrown away, and a card moved to DOING there is not work anyone asked for:
// the loop stays off so no test ever wakes the user's real pi-web (or spawns a `pi -p`).
// A test that wants the loop passes its own `loop`/`wake` to startServer instead.
process.env.KANBAN_LOOP_MS ??= "0";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js") && context.parentURL) {
      const url = new URL(specifier, context.parentURL);
      const asJs = fileURLToPath(url);
      if (!existsSync(asJs) && existsSync(`${asJs.slice(0, -3)}.ts`)) {
        return { url: pathToFileURL(`${asJs.slice(0, -3)}.ts`).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  }
});
