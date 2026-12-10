# Trình duyệt riêng tư / Browser automation (MVP)

iOS 15+. Native WKWebView full-screen browser with up to four manually opened tabs. Each tab retains its own navigation history and shares one nonpersistent WKWebsiteDataStore and process pool for the session. No Tauri IPC, Drive cookies, session credentials, custom URL schemes, arbitrary JS input, or popup window creation. Default TLS validation and HTTPS-only navigation. No VPN/proxy.

The compact puzzle-piece menu contains built-in automation and page tools (copy current address, zoom). The recipe editor is in a dialog on the Browser tab, not an always-visible panel. Third-party Chrome/WebKit extension installation and Userscripts are not implemented.

Recipes: up to 20 steps, 1–120 second waits (600 seconds total), bounded scroll and CSS selector click. Each click requires native approval. Wait countdown uses monotonic uptime; pause/resume available while waiting. Switching tabs pauses a waiting task, otherwise stops it. Resume only from the original tab and origin; navigation in the recipe tab stops the task even while paused. Closing its tab, app resignation, lock/logout or stop cancels the recipe. No background or multi-page autonomous task, CAPTCHA solver, verification bypass or fake ad interactions. Use only on sites where automation is permitted.

Manual verification on physical iPhone:
1. Open an HTTPS test page, create up to four tabs, switch without reload; verify cookie sharing on the same origin and independent back/forward history.
2. Open the puzzle menu; test copy address, zoom, compact recipe dialog and iPad action-sheet anchoring.
3. Run a 90-second wait on a permitted test page; pause/switch tabs, verify the countdown freezes, return and resume explicitly. Stop during a wait.
4. Confirm a harmless selector click; missing selector stops. Navigate or close the recipe tab while paused; verify cancellation. No offscreen actions.
5. Check HTTP/custom schemes/popups, app lock/logout/background; verify session cleanup and no Drive access.
6. Run frontend build, Rust tests, Codemagic iOS compile and physical-device tests.

No third-party source copied.
