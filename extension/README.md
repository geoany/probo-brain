# Probo Brain, the browser extension

The vault of Probo Brain inside a Chromium browser (Brave, Chrome, Edge):

- **Fill a login.** On a login page, a small elephant sits in the fields, to the left of the site's own icons. Focusing one opens the accounts the vault holds for this site. Choosing one opens the extension's window: one touch (Windows Hello, Touch ID, a security key), and the login and password are filled in. Every fill asks for a touch.
- **Generate a password.** On a "new password" field, the menu offers a generated password and fills both fields.
- **Save an account.** After a form with a password is sent and the login is over (no password field left on screen), if the vault does not know this login on this site (or if its password changed), the extension's window offers to save it. Saving a new account needs no touch; changing an existing password needs one.

**The extension's window** opens at the top left of the browser window, just under its toolbar. Everything that must outlive a page change happens there, never in the page: the passkey touch, the offer to save, its confirmation.

It is plain JavaScript, Manifest V3, with no build step and no dependency.

## Install

1. In the browser, open `brave://extensions` (or `chrome://extensions`) and turn on developer mode.
2. "Load unpacked", then choose this `extension/` folder.
3. The connection page opens: the address of your Probo Brain, a name for this device, the code of the authenticator app, then one passkey touch.

The vault must have been opened once in the app since the server copy of the vault key was introduced: the extension's fills are decrypted by the server with it.

## How it is protected

- The extension makes the passkey touch itself: Chrome lets an extension claim the RP ID of a site it has host permissions on (Chrome 122 and later). The touch then carries the extension's origin, `chrome-extension://<id>`, which the server records at pairing and requires on every later touch.
- Pairing needs a passkey touch **and** the authenticator app's code, and sends a Telegram alert. The extension receives a device token; the server keeps only its fingerprint. Removing the extension in Réglages, section Coffre, cuts it off at once.
- The content script never sees the token and never chooses the site: the background reads the host from the tab, and the server only fills an account on a page of that account's domain.
- Everything drawn in a page lives in a closed shadow root, so the page cannot read the list of accounts. Nothing there is loaded by URL (icons are SVG built node by node, favicons are painted into a canvas), so a page's Content-Security-Policy cannot break it.
- The journal records every fill, save and change, never a value.

Server side: `server/vault/extension.js`. End-to-end test: `node scripts/e2e-extension.mjs` (headless Chromium loading this folder, virtual passkeys).
