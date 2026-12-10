# What I'd change to run this in production

1. **Real notification channel.** Replace the mock-email Code nodes with a transactional email provider (Postmark/Resend) using an n8n credential. Add an unsubscribe/preferences flag on `users` and check it in Convex before enqueueing.
2. **Hosted, hardened n8n.**
   - Run n8n in queue mode with Postgres (not SQLite) and Redis, behind HTTPS.
   - Restrict the webhook path to Convex's egress, or add mTLS.
   - Set `N8N_ENCRYPTION_KEY` and store secrets in n8n credentials or an external secrets store. Today they are container env.
   - Turn on owner SSO.
3. **Secret rotation.** Accept two secrets per direction during a rotation window (`v1=` signatures checked against current and previous). The `v1=` prefix is there so the scheme can change later.
4. **Roles from Clerk.** Move the admin allowlist to Clerk organization roles or `publicMetadata`, carried in the JWT template and still verified in Convex. Log every admin action (remove listing, trusted toggle) to an audit table.
5. **Outbox hygiene.**
   - Archive delivered outbox rows and old automation events with a Convex cron.
   - Alert, via Slack/Sentry, when failed deliveries or `workflow_error` events appear, not only in the admin page.
6. **Time zones.** Store each neighborhood's time zone. Run the reminder workflow in that zone instead of UTC, and compute "overdue" with it.
7. **Abuse and scale.**
   - Rate-limit requests per user (Convex rate-limiter component).
   - Paginate lists.
   - Add search.
   - Add image uploads with moderation for listings.
8. **Environments and deploys.**
   - Use separate Clerk/Convex/n8n instances for preview and prod.
   - Run `npx convex deploy` from CI after tests.
   - Version-control the workflow JSON and import it in CI instead of editing it in the UI.
9. **Observability.** Add structured logs with the `eventId` carried end to end (Convex → n8n → write-back), so one loan's notification can be traced across both systems.
