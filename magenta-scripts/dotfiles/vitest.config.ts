import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["*.test.ts"],
    env: {
      INTENTS_CLI: path.resolve(
        import.meta.dirname,
        "../../magenta-skills/intents/scripts/intents.ts",
      ),
    },
  },
});
