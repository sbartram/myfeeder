# Files

- [myfeeder Domain Concepts (Feed, Article, Folder, Board, Integration)](concepts.md) - Explains the core content/collection data model — Feed, Article (including the extracted-content reader-view cache), Folder, Board/BoardArticle, IntegrationConfig — their schema, relationships, Flyway migration history (V1-V5), and the business rules around article sort order, cursor pagination, dedup, and read/starred state that every API consumer must respect.
- [Interest Ranking Domain Model (Jev Scoring, Learned Weights, Engagement)](interest-ranking.md) - The six interest-ranking tables (profile, topics, scores, feedback, engagement, suggestion dismissals), their lifecycle invariants, and the learned-weight blend formulas and tier thresholds that score/ranking changes must preserve.
