# 0028: The sign-in page: a gold tree in 3D and a form of glass

Asked for by the owner on 2 January 2027: "a wonderful login page", with the tree as a 3D model that
shakes, and a form that is "very great". Builds on 0026 (dark cherry and gold, our own artwork).

- The tree is the New Win logo. Its own shapes (`logo-shapes.ts`) are made solid in the browser. There
  is no model file and nothing is loaded from outside.
- New package: `three` (MIT licence), bundled in the app. It is in a file of its own (about 165 kB
  packed), loaded after the form and only on the sign-in pages.
- The form is there first and works without the tree. The tree is made in small pieces, so typing
  does not wait for it.
- The flat swaying tree stays for a device without 3D, one that saves data, or one that draws too slowly.
  Who asked for less motion sees the gold tree standing still.
- After a right password a gust passes for 0.65 seconds before the next page. Without the gold tree
  there is no wait.
- Sign-in rules, passwords and limits on attempts are the same as before. New on the form: show the
  password, and a line when Caps Lock is on.
