This D1 migration directory contains Content Automation's article, publication,
notification, blog plan and run, BlogAgent task/session, email reminder, and
article idempotency, and multi-article series schemas. Publication attempt tokens and lease deadlines
fence concurrent Agent retries while the Worker calls Platform. The CSDN
cooldown is claimed atomically per user; the daily cap counts successful
publication records in the current UTC day. Article idempotency keys are unique
per owner and are bound to a SHA-256 request fingerprint. Migration `0010`
stores the owner-scoped reminder schedule and delivery lease. Migration `0011`
stores short leases for active notification SSE connections and expiring
diagnostic broadcasts; diagnostic events are never inserted into the durable
per-user notification table. Migration `0012` stores owner-scoped image metadata;
image bytes remain in Aliyun OSS under the configured media object prefix.

Migration `0013` persists editable content-series drafts and links activated one-shot article plans by series and day. Series activation inserts all child plans and changes the series state in one D1 batch; only Local, CSDN, and Juejin are currently selectable for publication.

Migration `0014` persists each BlogAgent task's resolved generation mode. Existing tasks stay on the full workflow; new ordinary writing requests use the quick path unless they need research and independent review.

Migration `0015` adds owner-scoped expression indexes for managed article pagination
and counts. The display-order expression matches the mapper's `COALESCE(published_at,
updated_at)` order; no data is rewritten. Apply this migration to Content D1 before
expecting the query-plan improvement.

Migration `0016` distinguishes scheduled reminders from immediate email. Apply it
before deploying Content or Agent changes. Immediate requests are persisted before
delivery, claimed at most once, and never automatically resent after an uncertain
delivery. Existing reminders default to `SCHEDULED`.

Migration 0014: Admin UTC-window publication, generation and reminder indexes.

Migration `0019_managed_domains.sql` adds the administrator-only shared domain
register. Apply it to Content D1 before deploying the domain UI and Worker.
Opening dates use Asia/Shanghai at 09:00 (01:00 UTC). The existing cron catches
up missed dates once, claims bounded batches with a ten-minute lease, and retries
delivery up to three attempts. Saving resets the reminder; renewals must update
both dates. Mail uses the existing Platform Integration reminder transport and
requires its saved sender and mail credentials. No registrar API is called.
As with the existing mail transport, a crash after provider acceptance can cause
duplicate delivery on lease recovery; exactly-once email is not guaranteed.

Migration `0020_domain_providers.sql` adds administrator-shared registrar accounts,
optional AES-GCM encrypted passwords, default notification addresses, credential-read
audit events, and nullable `managed_domain.provider_id` links. Apply it before deploying
the new Content Worker and registrar account UI. Existing domains retain their manual
registrar and renewal links until explicitly associated. The password key is derived
from the existing MASTER_ENCRYPTION_KEY using a dedicated HKDF context; no new secret
is required. Lists and save responses expose only hasPassword; an authenticated ADMIN
POST reads the password with no-store headers and an audit event. Mail and outgoing
console links never contain credentials. Blank password updates preserve existing
values; clearPassword explicitly removes one. Linked registrar accounts cannot be
deleted. Each domain still requires its own notification recipient.
