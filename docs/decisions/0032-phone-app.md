# 0032 New Win as an app on the phone

Date: 2 January 2027. The owner asked to install New Win on the phone like an app (§21.5) and approved the plan.

- **Installed from the browser, without a store.** On Android the Profile page and the sign-in page have
  "Install app". Apple allows no such button, so an iPhone shows its two steps. It opens without the
  address bar and has its own icon.
- **"No internet" page.** When a page cannot be opened, the phone shows our own page with "Try again". It goes
  on by itself when the line is back. The plan said "Nothing was saved"; the phone cannot know that, so the
  page asks the person to look before entering something again.
- **No customer on the phone.** `public/sw.js` keeps four files of that one page and nothing else. Working
  without internet (§19.7, Q-44) is not part of this.
- **Papers open in a box.** An installed app has no browser tabs, and an iPhone could leave the person on
  an empty page. In the app every PDF, photo and Excel file comes in a box: "Open, print or send" gives the
  list of the phone, "Save" keeps the file. In the browser nothing changed.
- The app reaches the edges of an iPhone; the bar at the bottom keeps free of the line there.

## A fault found on the way
The browser rules of the site (Content-Security-Policy) blocked "Send" of a receipt: the page could not read the
paper it had just downloaded. `connect-src` now has `blob:`, which reaches no other site. The screen
tests ran without these rules, so nobody saw it; now they run with the rules from the Caddyfile.

## Good to know
- The app belongs to the address it was installed from. After the move to the real domain it is installed again.
- On an iPhone the app and Safari sign in separately.
- Tested as iPhone (the engine of Safari) and Android (Chrome), with the installed app imitated. Installing, the list of the
  phone and printing still need a try on real phones.
