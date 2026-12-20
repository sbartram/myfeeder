# Files

- [Interest Ranking & Engagement Learning Architecture](interest-ranking.md) - Runtime shape of the Jev-based interest-scoring subsystem - the app-owned TypeSafeClient bean, the bounded scoring executor/queue, the periodic sweep, event-driven ingest scoring, and the query-time blend that re-ranks articles without extra Jev calls.
- [myfeeder Architecture Overview](overview.md) - Explains the runtime architecture of myfeeder — Spring Boot backend package layout (including the config/scheduler/integration additions for Jev-based interest scoring), Spring Data JDBC persistence, React 19 SPA frontend layout/state, and how backend and frontend fit together in one deployable jar.
