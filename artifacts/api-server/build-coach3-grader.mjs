// Bundles the mobile Coach grader for the server. Fail-soft: if this step
// breaks, the API still deploys and Coach v3 reports grader_unavailable.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const dir = path.dirname(fileURLToPath(import.meta.url));
const stubFor = new Map([
  [/stadium-mobile[\\/]lib[\\/]api\.ts$/, path.join(dir, "grader/stubs/network.ts")],
  [/stadium-mobile[\\/]lib[\\/]expoUpdatesAccess\.ts$/, path.join(dir, "grader/stubs/network.ts")],
]);

const stubPlugin = {
  name: "coach3-stub-network",
  setup(b) {
    b.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData?.skip || args.kind === "entry-point") return null;
      const r = await b.resolve(args.path, { kind: args.kind, importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, pluginData: { skip: true } });
      if (r.errors.length) return null;
      for (const [re, target] of stubFor) if (re.test(r.path)) return { path: target };
      return null;
    });
  },
};

export async function buildCoach3Grader(outfile = path.join(dir, "dist/coach3Grader.mjs")) {
  await build({
    entryPoints: [path.join(dir, "grader/entry.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "warning",
    plugins: [stubPlugin],
    external: ["react-native", "expo-constants", "expo/*", "expo-updates", "@react-native-async-storage/*"],
  });
  return outfile;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildCoach3Grader().then(
    (f) => console.log(`coach3 grader built: ${f}`),
    (e) => { console.error("coach3 grader build failed (non-fatal):", e?.message ?? e); },
  );
}
