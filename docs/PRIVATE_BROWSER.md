# Trình duyệt riêng tư / Browser automation (MVP)

iOS only, minimum iOS 15. Native WKWebView presented full screen with a nonpersistent website data store. It does not use Tauri WebView IPC or share the Drive webview's cookies and credentials. No arbitrary JavaScript input, no custom URL schemes, no popup window creation, default TLS validation. HTTPS only (not a VPN).

The user chooses a URL, builds a bounded recipe (20 steps, waits 1–120 seconds, total wait ≤600 seconds, scroll ±4000 px, CSS selector), opens the browser and explicitly starts the recipe. Clicks require a native confirmation for each step. Recipe stops at navigation, on backgrounding, lock/logout, or manual stop. Use only on pages where automation is permitted; no CAPTCHA solver, anti-bot evasion, fake ad interaction or link-gate bypass logic. Native WebKit can reject synthetic clicks for actions requiring real user activation.

Current scope: single ephemeral browser session, no saved recipes, no VPN/proxy, no simultaneous background tabs, no desktop or server worker. No changes to entitlements, network permissions, or the main CSP. Browser closes on app resignation; a suspended app cannot guarantee timer execution.

Manual verification on physical iPhone:
1. Open Browser tab, enter an HTTPS test page you control, verify back/forward/reload/close.
2. Add wait 90 seconds and scroll steps. Start in browser, verify scroll and stop cancellation.
3. Add a selector for a harmless button on the test page, confirm click and verify state. Missing selector must stop.
4. Try HTTP, a custom scheme, a popup, navigation, lock/logout and backgrounding; confirm they are blocked or stop the recipe as specified.
5. Check no Drive data/session is exposed and reopening clears browsing data.
6. Run Rust unit tests and frontend build; compile signed iOS IPA with Codemagic and verify on device.

No third-party source copied.
