import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "node_modules",
      ".claude/worktrees",
      "dist",
      "coverage",
      "playwright-report",
      "test-results",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["src/server/**", "src/shared/**", "tests/**", "*.config.ts"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["src/client/**"],
    languageOptions: { globals: globals.browser },
  },
);
