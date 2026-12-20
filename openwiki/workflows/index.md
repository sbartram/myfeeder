# Files

- [Feed Lifecycle Workflow (Subscribe, Poll, Backoff, Retention)](feed-lifecycle.md) - Walks through how a feed is subscribed, scheduled, polled on a recurring basis with error backoff, kept in sync via application events on save/delete, and eventually has old article content cleared by the retention job. Key file for anyone changing polling, scheduling, or article ingestion behavior.
- [Interest Ranking & Engagement Lifecycle](interest-ranking-lifecycle.md) - End-to-end walkthrough of interest ranking - ingest hand-off, Jev judging, raw-score storage, query-time blend into the Priority view, thumbs feedback, engagement capture, engagement-driven learning, and gap-discovery topic suggestions.
