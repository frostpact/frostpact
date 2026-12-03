## What and why

<!-- What the change does and the problem it solves. Link the issue: "Closes #123". -->

## How it was tested

<!-- The commands you ran, and what you checked by hand: Discord, the staff panel, the portal on a phone. -->

## Checklist

- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test` and `pnpm test:int` pass
- [ ] For `web/`: `pnpm --dir web typecheck`, `pnpm --dir web lint`, `pnpm --dir web test`, and the e2e stories when a page changes
- [ ] A new text of the portal is in the nine languages (en, ru, tr, zh-CN, de, fr, es, pt-BR, it)
- [ ] No secret, and no name of a real alliance, server or person (`bash scripts/check-neutral.sh`)
- [ ] The documentation says what changed (README.md, docs/, CHANGELOG.md)
