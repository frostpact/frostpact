# Accessibility

Frostpact has three parts that people use: the bot on Discord, the staff panel and the members' portal. Everyone in an
alliance should be able to do what the project offers them: sign in, read and write in the chat, sign up for events,
manage the members. This file says what is in place today, what is missing and how to report a barrier.

## Goals

- Every task of the staff panel and of the portal can be done with the keyboard alone and with a screen reader.
- Text and controls stay usable on a phone 320 px wide and with the page zoomed.
- The web apps aim at WCAG 2.2 level AA. This is a target, not a claim of conformance: they have not been evaluated
  against it.

## What is in place

- Controls are buttons, links and form fields with an accessible name. Most of the end-to-end tests find elements by
  their role and name, the way assistive technologies do.
- Interactive elements show a visible focus ring.
- Dialogs, drawers and menus take the focus when they open and close with Escape.
- Most status messages and errors are announced through live regions.
- Icon-only buttons have a text label. The links that open a new tab say so to screen readers, in the panel, on the
  pages of the portal and inside the messages and cards of the portal chat.
- In the portal chat, an image posted on Discord has the alt text its author wrote there, or its file name when there
  is none.
- In the forums of the portal, the icon of a forum or of a media channel in the Chat and the marks of a pinned, locked
  or closed post have a name; the tags of the filter say whether they are pressed; a search or a filter that empties
  the list says so to screen readers.
- The donation announcement on Discord gives its animated GIF an alt text, and its text carries what the GIF shows,
  the monthly goal before and after the donation included.
- The portal sets the language of the page to the one the member chose, among nine languages.
- The staff panel and the portal have a light and a dark theme. They start from the theme of the system and follow it
  until the person chooses one; the choice is saved in the browser.
- The neutral text colours (`ink`, `ink-muted`, `ink-faint`) keep a contrast of at least 4.5:1 on the surfaces of
  their theme, in both themes.
- The charts of the panel (AI usage) have a legend with the names of their series, a table with the same numbers behind Show data, and colours checked for the common colour vision deficiencies on the surfaces of both themes. The budget meter says its level in words, and with an icon too when it nears or reaches the budget, not only in colour.
- With the reduced motion setting of the system, the animations and transitions of the panel and of the portal stop;
  spinners and loading placeholders stay on screen, still.
- The bars fixed at the top and at the bottom of the screen set the scroll padding of the page to their height, so
  that the browser brings a control that takes the focus into the part of the screen they leave free (WCAG 2.4.11).
- The CI checks the main pages of the panel (Settings → AI and AI usage among them) and of the portal (the page
  of a forum, of a post and of a media channel, and the New post page of a forum, among them) with axe-core (through `@axe-core/playwright`), signed
  out and signed in, with the Help me write panel of the New post page and the differences of Update with AI open, in the light and in the dark theme, on a desktop and on a phone viewport, with the rules tagged
  `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`: any violation fails the build. No rule is turned off.

## Supported environments

- The CI runs the web apps in Chromium, with a desktop viewport and a phone viewport (Pixel 7). The bottom bar of the
  portal is also checked 320 px wide in the languages with the longest words.
- Firefox, Safari and screen readers are not part of the CI.
- The messages, buttons and menus of the bot are drawn by the Discord apps: their accessibility depends on Discord.

## Known barriers

- The web apps have not had an accessibility audit, and screen reader testing is not part of the release checks.
- Automated checks find only a part of the barriers. axe checks the main pages as they open: dialogs, menus, forms with
  errors and the other states of a page, and the pages left out of the list, are not checked automatically, except the
  Help me write panel and the differences of Update with AI.
- In the portal, the close button of the Sign out and Delete my data dialogs is named in English, whatever the
  language of the member.
- The staff panel is available only in English.

## Reporting a barrier

Open an issue and say what you tried to do and what stopped you. You do not need to tell us about a disability, and
screenshots or recordings are welcome but never required. If you prefer to write privately, use
<contact@frostpact.com>.

An installation is run by the staff of its alliance: they manage its content (channels, roles, events). Barriers in the
software itself belong here.

## How we respond

Maintainers acknowledge the report, add the `accessibility` label and keep the discussion in the issue. A barrier that
stops someone from completing a task is handled as a bug. Frostpact is maintained by volunteers: there is no guaranteed
response time.

## For contributors

These apply to people and to coding agents alike.

- Use native elements (`button`, `a`, `label` with its field) and the existing components: `Modal` and `Drawer` already
  handle the focus and Escape.
- Give every control an accessible name: an icon-only button needs `aria-label`; an image needs `alt`, empty when it
  is decorative.
- Keep the focus ring of the existing classes (`focus-visible:ring-…`).
- Do not carry information by color alone, and keep the contrast of the existing color tokens in both themes.
- Announce the result of an action that finishes later with the existing `role="status"` or `aria-live` patterns.
- In the end-to-end tests, find elements with `getByRole` and `getByLabel`.
- Add a new page to the axe checks: `web/e2e/a11y.spec.ts` for the panel, `web/e2e/portal/a11yPages.ts` for the
  portal.

## Ownership and updates

The maintainers of the repository keep this file current, and change it through pull requests like the code.
Suggestions are welcome as issues or pull requests.
