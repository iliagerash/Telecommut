import js from "@eslint/js";
import tseslint from "typescript-eslint";
import astroParser from "astro-eslint-parser";
import astroPlugin from "eslint-plugin-astro";
import globals from "globals";

export default [
  {
    ignores: [
      "dist/**",
      "**/dist/**",
      ".astro/**",
      "**/.astro/**",
      "node_modules/**",
      "**/node_modules/**",
      "drizzle/meta/**",
      "**/drizzle/meta/**",
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...astroPlugin.configs.recommended,
  {
    files: ["**/*.astro"],
    languageOptions: {
      parser: astroParser,
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: [".astro"],
      },
    },
  },
  {
    // The GA guard's gtag() must push the arguments object itself: gtag.js reads it, and a rest-parameter array breaks it. The rule is
    // turned off here, not by a comment, because the inline script (and any comment in it) is served to every visitor.
    files: ["src/layouts/PublicLayout.astro", "src/layouts/PublicLayout.astro/**"],
    rules: { "prefer-rest-params": "off" },
  },
];
