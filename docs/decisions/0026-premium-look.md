# 0026: The premium look

Date: 1 January 2027. Status: approved by the owner from a picture they sent. Replaces the look of
0013 (purple) and refines C-32 (dark cherry and gold). No rule, figure, label or permission changed.

## What was decided

- **Menu**: dark cherry, gold filled icons, a gold glow round the open page, a lamp on a kolam below.
  The lamp takes the room the menu leaves and goes when there is too little. The ☰ button folds the
  menu to pictures; a laptop starts folded, a desktop starts open.
- **Dashboard**: tinted boxes with round badges. The small bars and hills in the boxes are only
  pictures and stand for no figure. Names stay as agreed in C-01.
- **Bell**: the app sends no notices. The bell shows the sum of the tabs of Work to do and opens that
  list. It asks only after the page itself is there and not more than once in two minutes, and says so when the count could not be read.
- **Everywhere**: one style each for cards, buttons, tabs and heads of tables, in `styles.css`.
- **Artwork**: the lamp, coins, clipboard and ribbons are our own SVG drawings in `apps/web/public`.
  No AI or outside service made them, and the pages load nothing from outside.

## How it is kept right

- Words on a shaded surface are measured against its plain colour. So every shaded surface also names
  that plain colour, and `test/pages.test.ts` checks 4.5 to 1 on every page at four widths.
- `test/screens-look.test.ts` checks the bell, the folding menu, and that an amount of crores stays on
  one line inside its box from 375 to 1440 px.
