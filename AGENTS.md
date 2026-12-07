# Agents Guidelines

This document outlines the guidelines that must be followed by the agents working on this project.

## Code changes

This section outlines the steps to take in case of making code changes.

### After making code changes

- Run `pnpm lint:fix --format=agent`.

### Before considering the task finished

- Run `pnpm lint:fix --deny-warnings --format=agent` and ensure the linter does not report any errors.
- Run `pnpm test:coverage --reporter=minimal` and ensure the tests pass and coverage is at least 80%.

## 3rd Party Agent Skills Reference

- Included:
  - [karpathy-guidelines](.agents/skills/karpathy-guidelines/SKILL.md) is copied from [andrej-karpathy-skills GitHub repository](https://github.com/multica-ai/andrej-karpathy-skills)
- Recommended:
  - [ponytail](https://ponytail.dev)
  - [caveman](https://www.getcaveman.dev)
