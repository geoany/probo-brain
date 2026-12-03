/**
 * Equivalent domains: one account, several sites. A Microsoft account is typed
 * on login.live.com, a Proton one on account.proton.me while its address says
 * protonmail.com. Without this list the extension offers nothing on those pages.
 *
 * Used ONLY by the extension's door (extension.js), where a person fills a login
 * page in front of them. The agents' door stays bound to the domain of the
 * account's URL: an agent calls an API, it never types into a login page.
 *
 * The families come from Bitwarden's global equivalent domains
 * (github.com/bitwarden/server, src/Core/Utilities/StaticStore.cs, AGPL-3.0),
 * plus a few of our own at the end, marked as such.
 */

const FAMILIES = [
  ['youtube.com', 'google.com', 'gmail.com'],
  ['apple.com', 'icloud.com'],
  ['mymerrill.com', 'ml.com', 'merrilledge.com'],
  ['bing.com', 'hotmail.com', 'live.com', 'microsoft.com', 'msn.com', 'passport.net', 'windows.com', 'microsoftonline.com', 'office.com', 'office365.com', 'microsoftstore.com', 'xbox.com', 'azure.com', 'windowsazure.com', 'cloud.microsoft'],
  ['paypal.com', 'paypal-search.com'],
  ['amazon.com', 'amazon.com.be', 'amazon.ae', 'amazon.ca', 'amazon.co.uk', 'amazon.com.au', 'amazon.com.br', 'amazon.com.mx', 'amazon.com.tr', 'amazon.de', 'amazon.es', 'amazon.fr', 'amazon.in', 'amazon.it', 'amazon.nl', 'amazon.pl', 'amazon.sa', 'amazon.se', 'amazon.sg'],
  ['comcast.com', 'comcast.net', 'xfinity.com'],
  ['alibaba.com', 'aliexpress.com', 'aliyun.com', 'net.cn'],
  ['autodesk.com', 'tinkercad.com'],
  ['facebook.com', 'messenger.com'],
  ['disneymoviesanywhere.com', 'go.com', 'disney.com', 'dadt.com', 'disneyplus.com'],
  ['turbotax.com', 'intuit.com'],
  ['ebay.com', 'ebay.at', 'ebay.be', 'ebay.ca', 'ebay.ch', 'ebay.cn', 'ebay.co.jp', 'ebay.co.th', 'ebay.co.uk', 'ebay.com.au', 'ebay.com.hk', 'ebay.com.my', 'ebay.com.sg', 'ebay.com.tw', 'ebay.de', 'ebay.es', 'ebay.fr', 'ebay.ie', 'ebay.in', 'ebay.it', 'ebay.nl', 'ebay.ph', 'ebay.pl'],
  ['morganstanley.com', 'morganstanleyclientserv.com', 'stockplanconnect.com', 'ms.com'],
  ['airbnb.at', 'airbnb.be', 'airbnb.ca', 'airbnb.ch', 'airbnb.cl', 'airbnb.co.cr', 'airbnb.co.id', 'airbnb.co.in', 'airbnb.co.kr', 'airbnb.co.nz', 'airbnb.co.uk', 'airbnb.co.ve', 'airbnb.com', 'airbnb.com.ar', 'airbnb.com.au', 'airbnb.com.bo', 'airbnb.com.br', 'airbnb.com.bz', 'airbnb.com.co', 'airbnb.com.ec', 'airbnb.com.gt', 'airbnb.com.hk', 'airbnb.com.hn', 'airbnb.com.mt', 'airbnb.com.my', 'airbnb.com.ni', 'airbnb.com.pa', 'airbnb.com.pe', 'airbnb.com.py', 'airbnb.com.sg', 'airbnb.com.sv', 'airbnb.com.tr', 'airbnb.com.tw', 'airbnb.cz', 'airbnb.de', 'airbnb.dk', 'airbnb.es', 'airbnb.fi', 'airbnb.fr', 'airbnb.gr', 'airbnb.gy', 'airbnb.hu', 'airbnb.ie', 'airbnb.is', 'airbnb.it', 'airbnb.jp', 'airbnb.mx', 'airbnb.nl', 'airbnb.no', 'airbnb.pl', 'airbnb.pt', 'airbnb.ru', 'airbnb.se'],
  ['stackexchange.com', 'superuser.com', 'stackoverflow.com', 'serverfault.com', 'mathoverflow.net', 'askubuntu.com', 'stackapps.com'],
  ['docusign.com', 'docusign.net'],
  ['ubnt.com', 'ui.com'],
  ['yandex.com', 'ya.ru', 'yandex.az', 'yandex.by', 'yandex.co.il', 'yandex.com.am', 'yandex.com.ge', 'yandex.com.tr', 'yandex.ee', 'yandex.fi', 'yandex.fr', 'yandex.kg', 'yandex.kz', 'yandex.lt', 'yandex.lv', 'yandex.md', 'yandex.pl', 'yandex.ru', 'yandex.tj', 'yandex.tm', 'yandex.ua', 'yandex.uz'],
  ['proton.me', 'protonmail.com', 'protonvpn.com'],
  ['atlassian.com', 'bitbucket.org', 'trello.com', 'statuspage.io', 'atlassian.net', 'jira.com'],
  ['twitter.com', 'x.com'],
  // Ours.
  ['grok.com', 'x.ai'],
  ['telegram.org', 'telegram.me', 't.me'],
  ['instagram.com', 'threads.net'],
  ['linkedin.com', 'lnkd.in']
]

const FAMILY_OF = new Map()
for (const family of FAMILIES) for (const d of family) FAMILY_OF.set(d, family)

const under = (host, domain) => host === domain || host.endsWith('.' + domain)

/**
 * The domains an account bound to `domain` also serves on, itself excluded.
 * The account's domain may be a subdomain of a listed one (mail.proton.me).
 */
export function equivalents (domain) {
  const d = String(domain || '').toLowerCase()
  for (const [listed, family] of FAMILY_OF) if (under(d, listed)) return family.filter(x => x !== listed)
  return []
}

/** True if a page of `host` belongs to one of the domains equivalent to `domain`. */
export const equivalent = (domain, host) => equivalents(domain).some(d => under(String(host || ''), d))
