## AI collaboration

Honne uses an owner-led, lightweight AI collaboration model. Read `docs/agents/working-agreement.md` before making changes. Use GitHub Issues only when durable product context or coordination is useful; small coherent changes do not require tracker ceremony.

Conversation language: pt-BR (source of truth: `docs/agents/language.md`). Git and GitHub artifacts are written in English. Learned project rules should be recorded in the relevant project guideline.

## Local feedback

Use the existing sample-data source instance at `http://localhost:7417` for the owner's UI feedback. After implementing and validating relevant changes, update that instance so the owner can test with its existing collection rather than having to use a separate preview. Preserve its data, take backups before upgrades, and review any new migration/rollback plan. See `docs/development.md` for the workflow. This does not authorize updating the personal release instance on port 18473, enabling public sharing, or publishing commits/releases.

## Guidelines

- `GUIDELINES.md`
- `backend/GUIDELINES.md`
- `frontend/GUIDELINES.md`
- `docs/agents/validation.md`
