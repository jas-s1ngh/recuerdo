# Testing Recuerdo (Judge & Reviewer Guide)

This guide walks through testing **Recuerdo** in a Jira Cloud site after installing the app.

---

## 1. The Welcome Screen & Demo Project

1. In Jira, open **Apps → Recuerdo** from the left sidebar.
2. The **first time** you open it on a fresh install, you'll see a welcome screen rather than the usual overview page. This is expected — Recuerdo has nothing to show on an empty site, so it offers to set up a realistic demo in one click rather than ask you to configure anything yourself.
3. Keep the default project name (or type your own) and click **Create demo project**. Recuerdo will:
   - Create a **dedicated Kanban software project** (never one of your existing projects, so the demo doesn't depend on what you already have in Jira).
   - Seed it with **ten issues** forming one cohesive story — a payment-service checkout outage — including:
     - a parent issue with two subtasks,
     - realistic multi-comment threads (a genuine investigation-and-fix back-and-forth, not placeholder text),
     - issues that are moved through multiple real statuses (e.g. To Do → In Progress → Done), not a single jump, so the status changelog has something to show,
     - a "blocks" link between two issues, alongside the more usual "relates to,"
     - a mix of resolved and still-open issues.
   - Best-effort, create a real **Confluence page** (an architecture doc and an on-call runbook) that two of the issues link to. If Confluence isn't enabled on your site, or anything about this step fails, setup continues without it — the affected issues simply won't mention a Confluence link, nothing else is affected.
   - Link two of the issues to **real Bitbucket pull requests** that were prepared ahead of time, so when Recuerdo reads them it is reading an actual public PR, not a fabricated link.
4. This takes a few seconds. Once it finishes, you won't see the welcome screen again on this install — the overview page takes over, showing **Still open**, **Needs a look**, and **Resolved** counts, then one section per project with its issue rows. Try the **search box** (click it to see your projects; type a project name, an issue title or an issue key such as `PAY-12`) and the **Show** filter buttons (All / Still open / Needs a look / Resolved / Explained by Recuerdo / ★ Starred). Click the ☆ next to a project or an issue to star it, then press **★ Starred** to see only starred items (it shows "You haven't starred anything yet" when there are none). Refresh the page to confirm your stars are still there.

**If project creation can't complete** (for example, the site has reached a project limit, or Confluence isn't available), Recuerdo reports the error plainly and offers the same secondary "Load sample data" path described in step 5 below, so you're never left stuck.

---

## 2. Test the Issue Panel & Citations

1. Open one of the created `recuerdo-demo` issues — **"Checkout times out under load"** is the richest one to start with (it has a linked Confluence page, a linked Bitbucket PR, and a "relates to" link to the connection-pool review ticket).
2. In the issue view, click **Recuerdo** under the issue apps/panel section.
3. Verify:
   - **AI Explanation & Inline Citations:** Recuerdo synthesizes the resolution (or current state if still open) with color-coded inline citation pills (e.g. `[1]`, `[2]`, or merged `[1][2]`).
   - **Citation Inspection Modal:** Click any citation pill to view the exact source quote, why it was cited, and the deep link (**View in Jira**, **View in Confluence**, or **View in Bitbucket**).
   - **A real Confluence citation:** on "Checkout times out under load" or "Database connection pool review," confirm a citation points to the real "Payment Service Architecture" Confluence page created during setup.
   - **A real Bitbucket citation:** on the same issue, confirm a citation surfaces the real linked pull request's title and description, not just a bare link.
   - **A parent/subtask relationship:** open "Payment service checkout outage — Oct incident" and confirm its subtasks ("Checkout times out under load," "Investigate checkout outage root cause") are reflected as linked/related work.
   - **Sources Filter:** Click **Sources** to toggle individual source categories (Issue description, Comments, Attachments, Status changelog, Confluence pages, Linked issues, Bitbucket PRs) and click **Refresh** to regenerate from only the selected sources.
   - **In-Panel Q&A:** Ask a follow-up question in the panel chat box (e.g., `"What was the root cause?"` or `"What is blocking this?"`) and confirm it answers with citations.
   - **Overview Sync:** Return to **Apps → Recuerdo** and click **Refresh** — the issue now shows Recuerdo's one-line summary.

---

## 3. Test the Rovo Agent (`Recuerdo`)

1. Open **Ask Rovo** (top navigation bar in Jira) and select the **Recuerdo** agent.
2. Try both lookup modes:
   - **By issue key:** `"Why was <ISSUE-KEY> resolved?"` (using one of the created sample issue keys).
   - **By description (no key):** `"Why was the checkout outage resolved?"` — Recuerdo searches issues you can see, lists candidate matches, and lets you confirm.
3. Verify that Rovo replies with a plain-language summary ending with a link to the issue and a pointer to the **Recuerdo** issue panel.

---

## 4. Test the Secondary "Load Sample Data" Path (Optional)

Most judges won't need this, since the welcome screen already seeds a complete demo project. It exists as a fallback for a second set of sample issues, or if the welcome setup couldn't complete:

- **Overview page:** if there's nothing to show (e.g. no issues updated recently), a "Load sample data" action appears in the empty-state message.
- **Issue panel:** on any issue with no Recuerdo data yet, a subtle "Load sample data" action is offered.

This path creates the same ten-issue story, but in whichever project you already have permission to create issues in, and runs strictly as your signed-in user — it never acts with the app's own identity, unlike the welcome screen's project/Confluence creation.

---

## 5. Run Automated Tests Locally

```bash
npm install
npm test
npm run lint
```

- `npm test` runs the 133-test suite (`test/run-tests.mjs`) covering content fingerprinting, citation grouping, comment windowing, Confluence/Linked-Issue/Bitbucket PR parsing, Rovo agent permission & injection guards, the welcome flow and demo-project creation, sample data creation (two-pass, subtasks-after-parent, multi-step transitions, links), overview grouping, filters, search and stars, privacy/TTL rules, and per-viewer visibility checks.
  - One suite (the scheduled health-check Lambda) reads a local infrastructure file that is deliberately excluded from version control, since it names real AWS account details. On a checkout without that file, the suite prints a clear "SKIPPED" message and the rest of the tests still run in full — this is expected and not a failure.
- `npm run lint` runs ESLint across `src/**/*`.
