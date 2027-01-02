# 0031 The app attacked on purpose, and tested on phones

Date: 2 January 2027. The owner asked to fix the weak points that can be fixed without New Win.

## What the attack found, and the fix
| Found | Fix |
|---|---|
| On Coolify every visitor had the address of the proxy, because only one proxy was counted and two stand in front. Twenty wrong sign-ins by one stranger stopped everybody for 15 minutes, and the audit log could not say where a person came from | Every address inside the server is skipped; the first one outside is the visitor. The same rule fits the office computer behind the tunnel |
| An office of more than 20 people behind one address could stop itself by signing in | A right password is no longer counted as a try of that address |
| "Change password" took any number of wrong passwords and wrote nothing down | It shares the limit of the other password box (5 in 15 minutes), and each wrong try is in the audit log |
| Four outside packages had known security holes (6 high, 5 moderate), and two tools used only for building | Updated. GitHub looks them up with every change and every Monday |

`apps/api/test/attack.test.ts` holds these and the attacks that were already stopped: harmful files,
altered links, copied cookies, another person's session, a changed role, commands typed as words, and
skipped steps: approving before the review, paying out without signed papers, a payment before the money
was given, of nothing, or on another person's loan. Own approvals are attacked in `lending-controls`,
approval before the GRT in `month`, double presses in `break-double`.

The address of the visitor is proven with made-up headers. After each change of the proxies, look at a new
sign-in on the site: it must show an address from outside.

One limit stays: somebody inside the office network can still pretend to have another address. The lock of
each account after 5 wrong passwords does not depend on the address.

This was done by the builder of the app. It does not replace a test by an outside expert.

## Phones
`screens-phones.test.ts` opens the pages as an iPhone (the engine of Safari) and as an Android phone
(Chrome), signs in and records a payment by touch. The days of the attendance page were too small to
press on a phone and are larger now. The sign-in page is
tested there without its moving 3D tree, which has not been seen in Safari yet. It is not a real phone: camera, weak network and sunlight still
need one.

## Not changed
Sign-in stays with a password only (decision 0010).
