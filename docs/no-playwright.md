---
name: Playwright-Not-Available
description: This project drives UI verification through the browser MCP tools, not a Playwright test dependency
---

# Playwright is not a project dependency

This repo has no Playwright dependency or `@playwright/test` runner. Do not introduce
Playwright config files or E2E test runner dependencies into `package.json`.

For visual verification, start a temporary Vite preview server using an untracked
scratch config/entry (never leave preview harnesses tracked inside `src/renderer/`)
and drive inspection via the `playwright-edge` MCP tools (`browser_navigate`,
`browser_resize`, `browser_evaluate`, `browser_take_screenshot`), then delete any
temporary files and stop the server when done.
