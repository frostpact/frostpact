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
- Icon-only buttons have a text label. The links of the panel and of the portal pages that open a new tab say so to
  screen readers.
- The portal sets the language of the page to the one the member chose, among nine languages.
- The staff panel and the portal have a light and a dark theme.

## Supported environments

- The CI runs the web apps in Chromium, with a desktop viewport and a phone viewport (Pixel 7). The bottom bar of the
  portal is also checked 320 px wide in the languages with the longest words.
- Firefox, Safari and screen readers are not part of the CI.
- The messages, buttons and menus of the bot are drawn by the Discord apps: their accessibility depends on Discord.

## Known barriers

- No automated accessibility checker runs in the CI, the web apps have not had an accessibility audit, and screen reader
  testing is not part of the release checks.
- Animations (spinners, pulsing placeholders, transitions) do not follow the reduced motion setting of the system.
- The theme does not follow the system setting: it starts light, and each person switches it.
- In the portal chat, images posted on Discord use their file name as text alternative: the alt text written on Discord
  is not carried over.
- In the portal chat, links inside messages and embeds open a new tab without saying so.
- The donation announcement on Discord has an animated GIF without a text alternative. Discord has a setting that
  stops GIFs from playing on their own.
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

## Ownership and updates

The maintainers of the repository keep this file current, and change it through pull requests like the code.
Suggestions are welcome as issues or pull requests.
