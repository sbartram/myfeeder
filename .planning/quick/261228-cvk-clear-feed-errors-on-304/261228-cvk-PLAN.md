---
quick_id: 261228-cvk
type: quick
issue: myfeeder-w4p
---

# Clear feed errors on a 304 poll

<tasks>
<task type="auto">
  <name>Task 1: Treat a 304 as a successful poll, test first</name>
  <files>FeedPollingService.java, FeedPollingServiceTest.java, ManageFeedsDialog.tsx</files>
  <action>Reset the error state on a 304. Store ETag/Last-Modified only after a full ingest, so a parse failure is refetched instead of hidden by a 304.</action>
  <verify><automated>./gradlew test</automated></verify>
  <done>A 304 clears the errors; a parse failure keeps the old validators.</done>
</task>
</tasks>
