# Canvas browser check fixture

`scripts/check-canvas.mjs` builds this fixture with Vite and drives it with Playwright.
It intentionally uses a small chart with a guarded self-transition so the check covers
native zoom/pan, selection, tooltip, direction switching, simulation and Explorer.
