import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // copied in at build time, not ours
    "public/**",
  ]),
  {
    // The React Compiler rules flag the "keep the latest value in a ref" pattern the players
    // rely on (youtube-player.tsx, tv-player.tsx). Rewriting that is a playback risk, so these
    // stay visible as warnings and do not fail the PR check.
    rules: {
      "react-hooks/refs": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/set-state-in-effect": "warn",
    },
  },
]);

export default eslintConfig;
