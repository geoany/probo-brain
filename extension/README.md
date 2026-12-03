# Probo Brain Password, the browser extension

The vault of Probo Brain inside a Chromium browser (Brave, Chrome, Edge):

- **Fill a login.** On a login page, a small elephant sits in the fields, to the left of the site's own icons. Clicking a field (or a field the page focused itself) opens the accounts the vault holds for this site. Choosing one opens the extension's panel at the top right of the page: one touch (Windows Hello, Touch ID, a security key), and the login and password are filled in, the cursor left in the password so that Enter sends the form. Every password asks for a touch. The browser's passkey dialog belongs to the whole tab, not to the small panel.
- **A login in two steps** (Microsoft, Google, Proton, X: the login alone, then the password on the next screen): on the first screen, choosing an account fills the login at once, without a touch, since the menu shows it already. On the second, the same account comes first and the password asks for its touch.
- **Generate a password.** On a "new password" field, the menu offers a generated password and fills both fields. It is kept at once: whatever the site does next, it is offered to the vault once the sign-up is over.
- **Save an account.** Once a login is over (no password field left on screen), if the vault does not know this login on this site (or if its password changed), the same panel offers to save it, under the site's name, which can be corrected there. Saving a new account needs no touch; changing an existing password needs one. "Pas maintenant" (or Escape) is remembered until the browser closes.
- **The vault under the toolbar button.** The popup puts the current site's accounts first, with « Remplir », then every account, searchable by name, login or site. An opened account offers to copy its login, copy its password (one touch, in the page's panel), or open its site. The popup also holds the generator, the connection settings and a link to the full vault in Probo Brain. It never does WebAuthn itself: Windows Hello would close it by taking the focus.
- **Equivalent domains.** A Microsoft account serves on login.live.com, a Proton one on account.proton.me (`server/vault/domaines.js`, from Bitwarden's list). Only at the extension's door: the agents' door stays bound to the domain of the account's URL.

Fields inside open shadow roots are found (Reddit's web components), fields kept off the page or covered by a dialog get no elephant, and every value is typed like a person would: into the field, the value, out of the field (some forms only take a value when the field is left).

**The extension's panel** is an extension page (`panneau.html`) in an iframe inside the content script's closed shadow root. Everything that must outlive a page change happens there, never in the page's own DOM: the passkey touch, the offer to save, a password copy and their confirmations. A pending offer is shown again on the next page of the tab until it is answered. A site whose `Permissions-Policy` forbids passkeys to frames, or which already has a conditional passkey request pending (LinkedIn), gets the same panel in a tab next to it; that tab closes and reactivates the site's tab once done. A copied password goes through an offscreen document, because a service worker has no clipboard.

The toolbar icon and the in-page elephant are the filled blue elephant, on a transparent ground (`logo.svg`, `logo-petit.svg`; PNGs rendered by `scripts/make-icons.mjs`).

It is plain JavaScript, Manifest V3, with no build step and no dependency.

## Install

1. In the browser, open `brave://extensions` (or `chrome://extensions`) and turn on developer mode.
2. "Load unpacked", then choose this `extension/` folder.
3. The connection page opens: the address of your Probo Brain, a name for this device, the code of the authenticator app, then one passkey touch.

The vault must have been opened once in the app since the server copy of the vault key was introduced: the extension's fills are decrypted by the server with it.

## How it is protected

- The extension makes the passkey touch itself: Chrome lets an extension claim the RP ID of a site it has host permissions on (Chrome 122 and later). The touch then carries the extension's origin, `chrome-extension://<id>`, which the server records at pairing and requires on every later touch.
- Pairing needs a passkey touch **and** the authenticator app's code, and sends a Telegram alert. The extension receives a device token; the server keeps only its fingerprint. Removing the extension in Réglages, section Coffre, cuts it off at once.
- The content script never sees the token and never chooses the site: the background reads the host from the tab, and the server only fills an account on a page of that account's domain. A touch made in the panel's cross-origin frame carries the page as `topOrigin`; the server requires it to be that same site.
- Everything drawn in a page lives in a closed shadow root, so the page cannot read the list of accounts or the panel's session request. Nothing there is loaded by URL (icons are SVG built node by node, favicons are painted into a canvas), so a page's Content-Security-Policy cannot break it.
- Copying a password needs the same passkey verification as filling one. Only an extension page can ask the background to copy, and only the offscreen document touches the clipboard.
- The journal records every fill, copy, save and change, never a value.

Server side: `server/vault/extension.js`.

## Tests

- `node scripts/e2e-extension.mjs`: headless Chromium loading this folder, virtual passkeys, a throwaway vault and local test pages for every way of filling and saving, the popup included. `E2E_BROWSER=<path>` runs it in Brave; `E2E_CAPTURES=<dir>` saves every state of the panel and the popup; `E2E_TRACE=1` traces the CDP panel registration.
- `node scripts/real-sites-extension.mjs`: real login pages of real sites, a fake account per site, nothing ever sent. Its table says whether the passkey panel stayed in the page or moved to a tab. Sites change: run it after a change to `content.js`. One installation's own sites go in `data/real-sites.json`.

Both share `scripts/lib/extension-harness.mjs`.

An unpacked extension takes its id from the path of its folder: update it by replacing the folder's content, never by loading it from another folder, or it has to be paired again.
