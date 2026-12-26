# TSync — Repository Agent Rules

## Automatic Documentation Maintenance

> **Rule:** Whenever you add, modify, or remove any feature, route, dependency, environment variable, or deployment setting in this project, immediately update `PROJECT_DETAILS.md` (including the **Changelog / Last Updated** table and **Last Updated** date) in the same turn.

### Security & Public Repository Hygiene
- Never commit or write actual secret values, `.env` contents, MongoDB connection strings, Cloudinary API secrets, or `firebase-service-account.json` contents into `PROJECT_DETAILS.md`, `AGENTS.md`, `README.md`, or any tracked file.
- Document only environment variable **names** and public-safe deployment details.
